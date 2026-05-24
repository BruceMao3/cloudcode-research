// src/services/api/openai-translator/request.ts
//
// Translates Anthropic API request format to OpenAI ChatCompletion format.
// Handles: system prompts, messages, tools, tool_choice, images,
// tool_result splitting, thinking block stripping, and cache_control stripping.

// ---------------------------------------------------------------------------
// OpenAI-compatible types (defined inline since openai SDK is not a dependency)
// ---------------------------------------------------------------------------

export type OpenAIMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | OpenAIContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type OpenAIToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type OpenAITool = {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters: Record<string, unknown>
  }
}

export type OpenAIToolChoice =
  | 'auto'
  | 'required'
  | 'none'
  | { type: 'function'; function: { name: string } }

export type OpenAIChatCompletionParams = {
  model: string
  messages: OpenAIMessage[]
  max_tokens?: number
  stop?: string[]
  tools?: OpenAITool[]
  tool_choice?: OpenAIToolChoice
  stream?: boolean
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// Anthropic types (loosely typed to avoid hard dependency on SDK types)
// ---------------------------------------------------------------------------

type AnthropicContentBlock = {
  type: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: string | AnthropicContentBlock[]
  is_error?: boolean
  source?: {
    type: string
    media_type?: string
    data?: string
  }
  cache_control?: unknown
  [key: string]: unknown
}

type AnthropicMessage = {
  role: 'user' | 'assistant'
  content: string | AnthropicContentBlock[]
}

type AnthropicTool = {
  name: string
  description?: string
  input_schema: Record<string, unknown>
  cache_control?: unknown
}

type AnthropicToolChoice =
  | { type: 'auto' }
  | { type: 'any' }
  | { type: 'tool'; name: string }

type AnthropicSystemBlock = {
  type: 'text'
  text: string
  cache_control?: unknown
}

type AnthropicRequestParams = {
  model: string
  max_tokens: number
  system?: string | AnthropicSystemBlock[]
  messages: AnthropicMessage[]
  tools?: AnthropicTool[]
  tool_choice?: AnthropicToolChoice
  stop_sequences?: string[]
  stream?: boolean
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Translate a full Anthropic request params object to OpenAI ChatCompletionCreateParams.
 */
export function translateRequest(params: AnthropicRequestParams): OpenAIChatCompletionParams {
  const result: OpenAIChatCompletionParams = {
    model: params.model,
    messages: [],
  }

  // max_tokens
  if (params.max_tokens !== undefined) {
    result.max_tokens = params.max_tokens
  }

  // stop_sequences -> stop
  if (params.stop_sequences) {
    result.stop = params.stop_sequences
  }

  // stream
  if (params.stream !== undefined) {
    result.stream = params.stream
  }

  // system prompt -> system message at index 0
  const systemMessage = translateSystem(params.system)

  // messages
  const translatedMessages = translateMessages(params.messages)

  if (systemMessage) {
    result.messages = [systemMessage, ...translatedMessages]
  } else {
    result.messages = translatedMessages
  }

  // tools
  if (params.tools && params.tools.length > 0) {
    result.tools = params.tools.map(translateTool)
  }

  // tool_choice
  if (params.tool_choice) {
    result.tool_choice = translateToolChoice(params.tool_choice)
  }

  return result
}

/**
 * Translate just the messages array from Anthropic to OpenAI format.
 * Exported for use by roundtrip tests.
 */
export function translateMessages(messages: AnthropicMessage[]): OpenAIMessage[] {
  const result: OpenAIMessage[] = []

  for (const msg of messages) {
    if (msg.role === 'assistant') {
      result.push(translateAssistantMessage(msg))
    } else if (msg.role === 'user') {
      const expanded = translateUserMessage(msg)
      result.push(...expanded)
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function translateSystem(
  system: string | AnthropicSystemBlock[] | undefined,
): OpenAIMessage | null {
  if (!system) return null

  if (typeof system === 'string') {
    return { role: 'system', content: system }
  }

  // Array of text blocks -- concatenate, strip cache_control
  const text = system.map((b) => b.text).join('')
  return { role: 'system', content: text }
}

function translateTool(tool: AnthropicTool): OpenAITool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema,
    },
  }
}

function translateToolChoice(tc: AnthropicToolChoice): OpenAIToolChoice {
  switch (tc.type) {
    case 'auto':
      return 'auto'
    case 'any':
      return 'required'
    case 'tool':
      return { type: 'function', function: { name: tc.name } }
    default:
      return 'auto'
  }
}

/**
 * Translate an Anthropic assistant message.
 * - Strips thinking blocks
 * - Converts tool_use blocks to tool_calls
 * - Extracts text content
 */
function translateAssistantMessage(msg: AnthropicMessage): OpenAIMessage {
  // Simple string content
  if (typeof msg.content === 'string') {
    return { role: 'assistant', content: msg.content }
  }

  const textParts: string[] = []
  const toolCalls: OpenAIToolCall[] = []

  for (const block of msg.content) {
    switch (block.type) {
      case 'text':
        textParts.push(block.text!)
        break
      case 'tool_use':
        toolCalls.push({
          id: block.id!,
          type: 'function',
          function: {
            name: block.name!,
            arguments: JSON.stringify(block.input),
          },
        })
        break
      case 'thinking':
      case 'redacted_thinking':
        // Strip thinking blocks -- do not send to OpenAI
        break
      default:
        // Unknown block types are silently dropped
        break
    }
  }

  const content = textParts.length > 0 ? textParts.join('') : null
  const result: OpenAIMessage = { role: 'assistant', content }

  if (toolCalls.length > 0) {
    ;(result as any).tool_calls = toolCalls
  }

  return result
}

/**
 * Translate an Anthropic user message. This is the complex case because:
 * - tool_result blocks must be split into separate role:"tool" messages
 * - Remaining text/image blocks stay as a user message
 * - Tool messages must appear before the user message
 */
function translateUserMessage(msg: AnthropicMessage): OpenAIMessage[] {
  // Simple string content
  if (typeof msg.content === 'string') {
    return [{ role: 'user', content: msg.content }]
  }

  const toolMessages: OpenAIMessage[] = []
  const userParts: OpenAIContentPart[] = []

  for (const block of msg.content) {
    switch (block.type) {
      case 'tool_result':
        toolMessages.push(translateToolResult(block))
        break
      case 'text':
        userParts.push({ type: 'text', text: block.text! })
        break
      case 'image':
        userParts.push(translateImage(block))
        break
      case 'document':
        throw new Error(
          'PDF/document content blocks are not supported by the OpenAI API. ' +
            'Remove document blocks before sending to OpenAI-compatible providers.',
        )
      default:
        // Unknown blocks are silently dropped (e.g. cache_control-only blocks)
        break
    }
  }

  const result: OpenAIMessage[] = [...toolMessages]

  if (userParts.length > 0) {
    // Simplify: if there's exactly one text part, use string content
    if (userParts.length === 1 && userParts[0].type === 'text') {
      result.push({ role: 'user', content: userParts[0].text })
    } else {
      result.push({ role: 'user', content: userParts })
    }
  }

  return result
}

/**
 * Convert a tool_result block to an OpenAI tool message.
 */
function translateToolResult(block: AnthropicContentBlock): OpenAIMessage {
  let content: string

  if (typeof block.content === 'string') {
    content = block.content
  } else if (Array.isArray(block.content)) {
    // Content is an array of blocks -- extract text
    content = block.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
  } else {
    content = ''
  }

  // Prefix error results
  if (block.is_error) {
    content = content ? `ERROR: ${content}` : 'ERROR: (no details)'
  }

  return {
    role: 'tool',
    tool_call_id: block.tool_use_id!,
    content,
  }
}

/**
 * Convert an Anthropic image block to an OpenAI image_url content part.
 */
function translateImage(block: AnthropicContentBlock): OpenAIContentPart {
  const source = block.source!
  if (source.type === 'base64') {
    return {
      type: 'image_url',
      image_url: {
        url: `data:${source.media_type};base64,${source.data}`,
      },
    }
  }
  // URL-based images (if Anthropic ever supports them)
  throw new Error(`Unsupported image source type: ${source.type}`)
}
