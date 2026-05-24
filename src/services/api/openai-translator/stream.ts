// src/services/api/openai-translator/stream.ts
//
// Streaming translator: converts an OpenAI SSE chunk async iterable into
// Anthropic BetaRawMessageStreamEvent-shaped objects via an async generator.
//
// Maintains a state machine to track open text blocks, tool blocks, and
// emit proper start/delta/stop events in the Anthropic streaming protocol.

// ---------------------------------------------------------------------------
// OpenAI chunk types (inline — no openai SDK dependency)
// ---------------------------------------------------------------------------

type OpenAIToolCallDelta = {
  index: number
  id?: string
  function?: {
    name?: string
    arguments?: string
  }
}

type OpenAIDelta = {
  content?: string | null
  tool_calls?: OpenAIToolCallDelta[]
}

type OpenAIChunkChoice = {
  index: number
  delta: OpenAIDelta
  finish_reason: string | null
}

type OpenAIStreamChunk = {
  id: string
  object: string
  created: number
  model: string
  choices: OpenAIChunkChoice[]
}

// ---------------------------------------------------------------------------
// Anthropic-shaped event types emitted by the generator
// ---------------------------------------------------------------------------

type MessageStartEvent = {
  type: 'message_start'
  message: {
    id: string
    type: 'message'
    role: 'assistant'
    content: never[]
    model: string
    stop_reason: null
    stop_sequence: null
    usage: { input_tokens: number; output_tokens: number }
  }
}

type ContentBlockStartEvent = {
  type: 'content_block_start'
  index: number
  content_block:
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: Record<string, never> }
}

type ContentBlockDeltaEvent = {
  type: 'content_block_delta'
  index: number
  delta:
    | { type: 'text_delta'; text: string }
    | { type: 'input_json_delta'; partial_json: string }
}

type ContentBlockStopEvent = {
  type: 'content_block_stop'
  index: number
}

type MessageDeltaEvent = {
  type: 'message_delta'
  delta: { stop_reason: string }
  usage: { output_tokens: number }
}

type MessageStopEvent = {
  type: 'message_stop'
}

type StreamEvent =
  | MessageStartEvent
  | ContentBlockStartEvent
  | ContentBlockDeltaEvent
  | ContentBlockStopEvent
  | MessageDeltaEvent
  | MessageStopEvent

// ---------------------------------------------------------------------------
// finish_reason mapping
// ---------------------------------------------------------------------------

function mapFinishReason(reason: string | null): string {
  switch (reason) {
    case 'stop':
      return 'end_turn'
    case 'tool_calls':
      return 'tool_use'
    case 'length':
      return 'max_tokens'
    default:
      return reason ?? 'end_turn'
  }
}

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

type ToolBlockState = {
  id: string
  name: string
  args: string
  blockIndex: number
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Translate an OpenAI streaming response (async iterable of chunks) into
 * an async generator of Anthropic BetaRawMessageStreamEvent-shaped objects.
 */
export async function* translateStream(
  openaiStream: AsyncIterable<OpenAIStreamChunk>,
): AsyncGenerator<StreamEvent> {
  let messageStarted = false
  let activeTextBlock = false
  let textBlockIndex = -1
  const toolBlocks = new Map<number, ToolBlockState>()
  let blockIndex = 0

  // -- Helper: ensure message_start has been emitted --
  function* ensureMessageStarted(): Generator<MessageStartEvent> {
    if (!messageStarted) {
      messageStarted = true
      yield {
        type: 'message_start',
        message: {
          id: 'msg_stream',
          type: 'message',
          role: 'assistant',
          content: [] as never[],
          model: 'openai',
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      }
    }
  }

  // -- Helper: open a text block --
  function* openTextBlock(): Generator<ContentBlockStartEvent> {
    if (!activeTextBlock) {
      activeTextBlock = true
      textBlockIndex = blockIndex++
      yield {
        type: 'content_block_start',
        index: textBlockIndex,
        content_block: { type: 'text', text: '' },
      }
    }
  }

  // -- Helper: close the text block --
  function* closeTextBlock(): Generator<ContentBlockStopEvent> {
    if (activeTextBlock) {
      activeTextBlock = false
      yield {
        type: 'content_block_stop',
        index: textBlockIndex,
      }
    }
  }

  // -- Helper: close all open tool blocks --
  function* closeAllToolBlocks(): Generator<ContentBlockStopEvent> {
    for (const [, tool] of toolBlocks) {
      yield {
        type: 'content_block_stop',
        index: tool.blockIndex,
      }
    }
    toolBlocks.clear()
  }

  // Track whether any tool blocks were created (for stop_reason override)
  let hadToolBlocks = false

  // -- Helper: emit the ending sequence --
  function* emitMessageEnd(
    finishReason: string | null,
  ): Generator<MessageDeltaEvent | MessageStopEvent> {
    // OpenAI returns finish_reason: "stop" even when tool_calls are present
    // (happens with forced tool_choice). Override to "tool_use" if we saw tool blocks.
    const effectiveReason = hadToolBlocks ? 'tool_calls' : finishReason
    yield {
      type: 'message_delta',
      delta: { stop_reason: mapFinishReason(effectiveReason) },
      usage: { output_tokens: 0 },
    }
    yield {
      type: 'message_stop',
    }
  }

  // -- Helper: emit synthetic empty response --
  function* emitSyntheticEmptyResponse(
    finishReason: string | null,
  ): Generator<StreamEvent> {
    yield* ensureMessageStarted()
    yield {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }
    yield {
      type: 'content_block_stop',
      index: 0,
    }
    yield* emitMessageEnd(finishReason)
  }

  // -- Process chunks --
  let lastFinishReason: string | null = null
  let hasContent = false

  for await (const chunk of openaiStream) {
    const choice = chunk.choices?.[0]
    if (!choice) continue

    const delta = choice.delta
    const finishReason = choice.finish_reason

    // --- Text content ---
    if (delta.content != null && delta.content !== '') {
      hasContent = true
      yield* ensureMessageStarted()
      yield* openTextBlock()

      yield {
        type: 'content_block_delta',
        index: textBlockIndex,
        delta: { type: 'text_delta', text: delta.content },
      }
    }

    // --- Tool calls ---
    if (delta.tool_calls && delta.tool_calls.length > 0) {
      hasContent = true
      yield* ensureMessageStarted()

      // Close text block if open (text -> tool transition)
      yield* closeTextBlock()

      for (const tc of delta.tool_calls) {
        const existingTool = toolBlocks.get(tc.index)

        if (!existingTool && tc.id && tc.function?.name) {
          // First appearance of this tool call — emit content_block_start
          const toolIdx = blockIndex++
          const toolState: ToolBlockState = {
            id: tc.id,
            name: tc.function.name,
            args: '',
            blockIndex: toolIdx,
          }
          toolBlocks.set(tc.index, toolState)
          hadToolBlocks = true

          yield {
            type: 'content_block_start',
            index: toolIdx,
            content_block: {
              type: 'tool_use',
              id: tc.id,
              name: tc.function.name,
              input: {} as Record<string, never>,
            },
          }

          // If there are arguments in the first chunk, emit delta
          if (tc.function.arguments) {
            toolState.args += tc.function.arguments
            yield {
              type: 'content_block_delta',
              index: toolIdx,
              delta: {
                type: 'input_json_delta',
                partial_json: tc.function.arguments,
              },
            }
          }
        } else if (existingTool && tc.function?.arguments) {
          // Subsequent argument delta for existing tool
          existingTool.args += tc.function.arguments
          yield {
            type: 'content_block_delta',
            index: existingTool.blockIndex,
            delta: {
              type: 'input_json_delta',
              partial_json: tc.function.arguments,
            },
          }
        }
      }
    }

    // --- finish_reason ---
    if (finishReason) {
      lastFinishReason = finishReason

      if (!hasContent && !messageStarted) {
        // Empty response — emit synthetic sequence
        yield* emitSyntheticEmptyResponse(finishReason)
        return
      }

      // Close any open blocks
      yield* closeTextBlock()
      yield* closeAllToolBlocks()

      // Emit message end
      yield* emitMessageEnd(finishReason)
      return
    }
  }

  // Stream ended without a finish_reason (e.g. bare DONE with no chunks)
  if (!messageStarted) {
    yield* emitSyntheticEmptyResponse(lastFinishReason)
  }
}
