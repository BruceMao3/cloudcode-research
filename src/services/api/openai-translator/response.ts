// src/services/api/openai-translator/response.ts
//
// Translates OpenAI ChatCompletion responses to Anthropic BetaMessage-shaped objects
// so the engine can consume them without knowing which provider was used.

// ---------------------------------------------------------------------------
// OpenAI response types (inline — no openai SDK dependency)
// ---------------------------------------------------------------------------

type OpenAIFunctionCall = {
  name: string
  arguments: string
}

type OpenAIToolCall = {
  id: string
  type: 'function'
  function: OpenAIFunctionCall
}

type OpenAIMessage = {
  role: string
  content: string | null
  tool_calls?: OpenAIToolCall[]
  // DeepSeek extension
  reasoning_content?: string | null
  [key: string]: unknown
}

type OpenAIChoice = {
  index: number
  message: OpenAIMessage
  finish_reason: string
  [key: string]: unknown
}

type OpenAIUsage = {
  prompt_tokens: number
  completion_tokens: number
  total_tokens?: number
}

export type OpenAIChatCompletion = {
  id: string
  object: string
  created: number
  model: string
  choices: OpenAIChoice[]
  usage?: OpenAIUsage
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// Anthropic BetaMessage-shaped output types
// ---------------------------------------------------------------------------

type TextBlock = {
  type: 'text'
  text: string
}

type ThinkingBlock = {
  type: 'thinking'
  thinking: string
}

type ToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
}

type ContentBlock = TextBlock | ThinkingBlock | ToolUseBlock

type AnthropicUsage = {
  input_tokens: number
  output_tokens: number
}

export type AnthropicBetaMessageShaped = {
  id: string
  type: 'message'
  role: 'assistant'
  content: ContentBlock[]
  model: string
  stop_reason: string
  stop_sequence: null
  usage: AnthropicUsage
  _request_id: string
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Translate an OpenAI ChatCompletion response to an Anthropic BetaMessage-shaped object.
 */
export function translateResponse(completion: OpenAIChatCompletion): AnthropicBetaMessageShaped {
  const choice = completion.choices?.[0]
  if (!choice) {
    throw new Error(`translateResponse: no choices in completion "${completion.id}"`)
  }
  const message = choice.message

  // OpenAI returns finish_reason: "stop" even when tool_calls are present
  // (happens with forced tool_choice). Detect this and correct to "tool_use".
  const hasToolCalls = message.tool_calls && message.tool_calls.length > 0
  const stopReason = hasToolCalls ? 'tool_use' : translateFinishReason(choice.finish_reason)

  return {
    id: completion.id,
    type: 'message',
    role: 'assistant',
    content: translateContent(message),
    model: completion.model,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: translateUsage(completion.usage),
    _request_id: completion.id,
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function translateContent(message: OpenAIMessage): ContentBlock[] {
  const blocks: ContentBlock[] = []

  // DeepSeek reasoning_content -> thinking block (always first)
  if (message.reasoning_content) {
    blocks.push({ type: 'thinking', thinking: message.reasoning_content })
  }

  // text content block
  const text = message.content ?? ''
  blocks.push({ type: 'text', text })

  // tool_calls -> tool_use blocks (appended after text)
  if (message.tool_calls && message.tool_calls.length > 0) {
    for (const tc of message.tool_calls) {
      blocks.push(translateToolCall(tc))
    }
  }

  return blocks
}

function translateToolCall(tc: OpenAIToolCall): ToolUseBlock {
  let input: unknown
  try {
    input = JSON.parse(tc.function.arguments)
  } catch {
    // If arguments aren't valid JSON, keep as raw string
    input = tc.function.arguments
  }

  return {
    type: 'tool_use',
    id: tc.id,
    name: tc.function.name,
    input,
  }
}

function translateFinishReason(reason: string): string {
  switch (reason) {
    case 'stop':
      return 'end_turn'
    case 'tool_calls':
      return 'tool_use'
    case 'length':
      return 'max_tokens'
    default:
      return reason
  }
}

function translateUsage(usage: OpenAIUsage | undefined): AnthropicUsage {
  if (!usage) {
    return { input_tokens: 0, output_tokens: 0 }
  }
  return {
    input_tokens: usage.prompt_tokens,
    output_tokens: usage.completion_tokens,
  }
}
