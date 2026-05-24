// src/services/api/openai-translator/__tests__/stream.test.ts
import { describe, it, expect } from 'vitest'
import { translateStream } from '../stream.js'
import { MockOpenAIStream } from './helpers/mock-stream.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Collect all events from the async generator into an array. */
async function collect(stream: AsyncIterable<unknown>): Promise<any[]> {
  const events: any[] = []
  for await (const event of stream) {
    events.push(event)
  }
  return events
}

/** Find all events of a given type. */
function eventsOfType(events: any[], type: string): any[] {
  return events.filter((e) => e.type === type)
}

// ---------------------------------------------------------------------------
// 1. Pure text stream (full event sequence verification)
// ---------------------------------------------------------------------------
describe('translateStream — pure text stream', () => {
  it('emits the full Anthropic event sequence for a simple text response', async () => {
    const stream = new MockOpenAIStream([
      { delta: { content: 'Hello' } },
      { delta: { content: ' world' } },
      { delta: {}, finish_reason: 'stop' },
      'DONE',
    ])

    const events = await collect(translateStream(stream))

    // Verify event types in order
    const types = events.map((e: any) => e.type)
    expect(types).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ])

    // message_start has a message object with usage
    expect(events[0].message).toBeDefined()
    expect(events[0].message.role).toBe('assistant')
    expect(events[0].message.usage).toBeDefined()

    // content_block_start at index 0, type text
    expect(events[1].index).toBe(0)
    expect(events[1].content_block.type).toBe('text')
    expect(events[1].content_block.text).toBe('')

    // First text delta
    expect(events[2].index).toBe(0)
    expect(events[2].delta.type).toBe('text_delta')
    expect(events[2].delta.text).toBe('Hello')

    // Second text delta
    expect(events[3].index).toBe(0)
    expect(events[3].delta.type).toBe('text_delta')
    expect(events[3].delta.text).toBe(' world')

    // content_block_stop
    expect(events[4].index).toBe(0)

    // message_delta with stop_reason
    expect(events[5].delta.stop_reason).toBe('end_turn')

    // message_stop
    expect(events[6].type).toBe('message_stop')
  })
})

// ---------------------------------------------------------------------------
// 2. Text -> tool switch
// ---------------------------------------------------------------------------
describe('translateStream — text to tool switch', () => {
  it('closes text block and opens tool block on first tool_calls delta', async () => {
    const stream = new MockOpenAIStream([
      { delta: { content: 'Let me check.' } },
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_001',
              function: { name: 'get_weather', arguments: '{"ci' },
            },
          ],
        },
      },
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              function: { arguments: 'ty":"Paris"}' },
            },
          ],
        },
      },
      { delta: {}, finish_reason: 'tool_calls' },
      'DONE',
    ])

    const events = await collect(translateStream(stream))
    const types = events.map((e: any) => e.type)

    // Expect: message_start, text block start, text delta, text block stop,
    //         tool block start, tool delta, tool delta, tool block stop,
    //         message_delta, message_stop
    expect(types).toEqual([
      'message_start',
      'content_block_start',   // text block
      'content_block_delta',   // "Let me check."
      'content_block_stop',    // close text block
      'content_block_start',   // tool block
      'content_block_delta',   // first argument chunk
      'content_block_delta',   // second argument chunk
      'content_block_stop',    // close tool block
      'message_delta',
      'message_stop',
    ])

    // Verify the tool content_block_start
    const toolStart = events[4]
    expect(toolStart.index).toBe(1) // block index 1 (after text block 0)
    expect(toolStart.content_block.type).toBe('tool_use')
    expect(toolStart.content_block.id).toBe('call_001')
    expect(toolStart.content_block.name).toBe('get_weather')

    // Verify tool deltas are input_json_delta type
    expect(events[5].delta.type).toBe('input_json_delta')
    expect(events[5].delta.partial_json).toBe('{"ci')
    expect(events[6].delta.type).toBe('input_json_delta')
    expect(events[6].delta.partial_json).toBe('ty":"Paris"}')

    // message_delta stop_reason for tool_calls
    expect(events[8].delta.stop_reason).toBe('tool_use')
  })
})

// ---------------------------------------------------------------------------
// 3. Multiple interleaved tool calls
// ---------------------------------------------------------------------------
describe('translateStream — multiple interleaved tool calls', () => {
  it('tracks tool calls by index and emits separate content blocks', async () => {
    const stream = new MockOpenAIStream([
      // Tool call at index 0: first appearance with id + name
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_A',
              function: { name: 'tool_a', arguments: '{"x' },
            },
          ],
        },
      },
      // Tool call at index 1: first appearance with id + name
      {
        delta: {
          tool_calls: [
            {
              index: 1,
              id: 'call_B',
              function: { name: 'tool_b', arguments: '{"y' },
            },
          ],
        },
      },
      // More args for tool 0
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              function: { arguments: '":1}' },
            },
          ],
        },
      },
      // More args for tool 1
      {
        delta: {
          tool_calls: [
            {
              index: 1,
              function: { arguments: '":2}' },
            },
          ],
        },
      },
      { delta: {}, finish_reason: 'tool_calls' },
      'DONE',
    ])

    const events = await collect(translateStream(stream))
    const types = events.map((e: any) => e.type)

    // Should see: message_start,
    //   tool_a: start, delta({"x), delta(":1}), stop
    //   tool_b: start, delta({"y), delta(":2}), stop
    //   message_delta, message_stop
    //
    // But interleaved tool calls should emit in the order they arrive.
    // First appearance of tool at index 0 -> content_block_start
    // First appearance of tool at index 1 -> content_block_start for tool_b
    // But the content_block_stop events happen at finish.

    // Verify we have exactly 2 content_block_start for tool_use
    const toolStarts = events.filter(
      (e: any) => e.type === 'content_block_start' && e.content_block?.type === 'tool_use',
    )
    expect(toolStarts).toHaveLength(2)
    expect(toolStarts[0].content_block.id).toBe('call_A')
    expect(toolStarts[0].content_block.name).toBe('tool_a')
    expect(toolStarts[1].content_block.id).toBe('call_B')
    expect(toolStarts[1].content_block.name).toBe('tool_b')

    // Verify we have exactly 4 content_block_delta (2 per tool)
    const deltas = eventsOfType(events, 'content_block_delta')
    expect(deltas).toHaveLength(4)

    // All deltas should be input_json_delta
    for (const d of deltas) {
      expect(d.delta.type).toBe('input_json_delta')
    }

    // Verify we have 2 content_block_stop
    const stops = eventsOfType(events, 'content_block_stop')
    expect(stops).toHaveLength(2)

    // message_delta should have tool_use stop_reason
    const msgDelta = eventsOfType(events, 'message_delta')[0]
    expect(msgDelta.delta.stop_reason).toBe('tool_use')
  })
})

// ---------------------------------------------------------------------------
// 4. Empty response (synthetic event sequence)
// ---------------------------------------------------------------------------
describe('translateStream — empty response', () => {
  it('emits synthetic sequence when finish_reason arrives with no content', async () => {
    const stream = new MockOpenAIStream([
      { delta: {}, finish_reason: 'stop' },
      'DONE',
    ])

    const events = await collect(translateStream(stream))
    const types = events.map((e: any) => e.type)

    expect(types).toEqual([
      'message_start',
      'content_block_start',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ])

    // The content block should be an empty text block
    expect(events[1].content_block.type).toBe('text')
    expect(events[1].content_block.text).toBe('')

    // stop_reason should still be mapped
    expect(events[3].delta.stop_reason).toBe('end_turn')
  })

  it('emits synthetic sequence on bare DONE with no chunks', async () => {
    const stream = new MockOpenAIStream(['DONE'])

    const events = await collect(translateStream(stream))
    const types = events.map((e: any) => e.type)

    expect(types).toEqual([
      'message_start',
      'content_block_start',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ])
  })
})

// ---------------------------------------------------------------------------
// 5. Stream abort mid-text (verify partial events emitted)
// ---------------------------------------------------------------------------
describe('translateStream — stream abort mid-text', () => {
  it('emits partial events before the abort error', async () => {
    const stream = new MockOpenAIStream([
      { delta: { content: 'Hello' } },
      'ABORT',
    ])

    const events: any[] = []
    let thrownError: Error | undefined

    try {
      for await (const event of translateStream(stream)) {
        events.push(event)
      }
    } catch (err: any) {
      thrownError = err
    }

    // Should have emitted message_start, content_block_start, and text delta
    // before the abort
    expect(events.length).toBeGreaterThanOrEqual(3)
    expect(events[0].type).toBe('message_start')
    expect(events[1].type).toBe('content_block_start')
    expect(events[2].type).toBe('content_block_delta')
    expect(events[2].delta.text).toBe('Hello')

    // The error should propagate
    expect(thrownError).toBeDefined()
    expect(thrownError!.message).toBe('Connection aborted')
  })
})

// ---------------------------------------------------------------------------
// 6. Tool-only response (no text, straight to tool_calls)
// ---------------------------------------------------------------------------
describe('translateStream — tool-only response', () => {
  it('emits tool content blocks without a preceding text block', async () => {
    const stream = new MockOpenAIStream([
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_solo',
              function: { name: 'do_thing', arguments: '{}' },
            },
          ],
        },
      },
      { delta: {}, finish_reason: 'tool_calls' },
      'DONE',
    ])

    const events = await collect(translateStream(stream))
    const types = events.map((e: any) => e.type)

    expect(types).toEqual([
      'message_start',
      'content_block_start', // tool block (no text block before it)
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ])

    // The first content_block_start should be the tool
    expect(events[1].content_block.type).toBe('tool_use')
    expect(events[1].content_block.id).toBe('call_solo')
    expect(events[1].content_block.name).toBe('do_thing')
    expect(events[1].index).toBe(0) // block index 0 since no text block
  })
})

// ---------------------------------------------------------------------------
// 7. finish_reason "length" -> "max_tokens"
// ---------------------------------------------------------------------------
describe('translateStream — finish_reason "length"', () => {
  it('maps finish_reason "length" to stop_reason "max_tokens"', async () => {
    const stream = new MockOpenAIStream([
      { delta: { content: 'Partial response...' } },
      { delta: {}, finish_reason: 'length' },
      'DONE',
    ])

    const events = await collect(translateStream(stream))
    const msgDelta = eventsOfType(events, 'message_delta')[0]

    expect(msgDelta.delta.stop_reason).toBe('max_tokens')
  })
})
