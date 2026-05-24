// src/services/api/openai-translator/__tests__/response.test.ts
import { describe, it, expect } from 'vitest'
import { translateResponse } from '../response.js'

// Minimal OpenAI ChatCompletion factory for test clarity
function makeCompletion(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-abc123',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-4o',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: 'Hello, world!',
          tool_calls: undefined,
          ...((overrides.message as object | undefined) ?? {}),
        },
        finish_reason: 'stop',
        ...((overrides.choice as object | undefined) ?? {}),
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 20,
      total_tokens: 30,
    },
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 1. Basic text response -> text content block
// ---------------------------------------------------------------------------
describe('translateResponse — text content', () => {
  it('wraps plain text in a text content block', () => {
    const result = translateResponse(makeCompletion())
    expect(result.content).toEqual([{ type: 'text', text: 'Hello, world!' }])
  })

  it('sets role to assistant', () => {
    const result = translateResponse(makeCompletion())
    expect(result.role).toBe('assistant')
  })
})

// ---------------------------------------------------------------------------
// 2. tool_calls -> tool_use blocks (arguments JSON-parsed to input object)
// ---------------------------------------------------------------------------
describe('translateResponse — tool_calls', () => {
  it('converts a single tool_call to a tool_use block (with empty text block for null content)', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_001',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
          },
        ],
      },
      choice: { finish_reason: 'tool_calls' },
    })
    const result = translateResponse(completion)
    expect(result.content).toEqual([
      { type: 'text', text: '' },
      {
        type: 'tool_use',
        id: 'call_001',
        name: 'get_weather',
        input: { city: 'Paris' },
      },
    ])
  })

  it('converts multiple tool_calls to multiple tool_use blocks (with empty text block for null content)', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_001',
            type: 'function',
            function: { name: 'tool_a', arguments: '{"x":1}' },
          },
          {
            id: 'call_002',
            type: 'function',
            function: { name: 'tool_b', arguments: '{"y":2}' },
          },
        ],
      },
      choice: { finish_reason: 'tool_calls' },
    })
    const result = translateResponse(completion)
    expect(result.content).toHaveLength(3) // empty text + 2 tool_use
    expect(result.content[0]).toEqual({ type: 'text', text: '' })
    expect(result.content[1]).toEqual({
      type: 'tool_use',
      id: 'call_001',
      name: 'tool_a',
      input: { x: 1 },
    })
    expect(result.content[2]).toEqual({
      type: 'tool_use',
      id: 'call_002',
      name: 'tool_b',
      input: { y: 2 },
    })
  })
})

// ---------------------------------------------------------------------------
// 3. Text + tool_calls combined in same response
// ---------------------------------------------------------------------------
describe('translateResponse — text + tool_calls', () => {
  it('produces text block followed by tool_use blocks', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: "Let me check the weather.",
        tool_calls: [
          {
            id: 'call_001',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"London"}' },
          },
        ],
      },
      choice: { finish_reason: 'tool_calls' },
    })
    const result = translateResponse(completion)
    expect(result.content).toEqual([
      { type: 'text', text: "Let me check the weather." },
      {
        type: 'tool_use',
        id: 'call_001',
        name: 'get_weather',
        input: { city: 'London' },
      },
    ])
  })
})

// ---------------------------------------------------------------------------
// 4-6. finish_reason -> stop_reason mapping
// ---------------------------------------------------------------------------
describe('translateResponse — finish_reason mapping', () => {
  it('maps "stop" -> "end_turn"', () => {
    const result = translateResponse(makeCompletion({ choice: { finish_reason: 'stop' } }))
    expect(result.stop_reason).toBe('end_turn')
  })

  it('maps "tool_calls" -> "tool_use"', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_x',
            type: 'function',
            function: { name: 'fn', arguments: '{}' },
          },
        ],
      },
      choice: { finish_reason: 'tool_calls' },
    })
    const result = translateResponse(completion)
    expect(result.stop_reason).toBe('tool_use')
  })

  it('maps "length" -> "max_tokens"', () => {
    const result = translateResponse(makeCompletion({ choice: { finish_reason: 'length' } }))
    expect(result.stop_reason).toBe('max_tokens')
  })

  it('passes through unknown finish_reason values unchanged', () => {
    const result = translateResponse(makeCompletion({ choice: { finish_reason: 'content_filter' } }))
    expect(result.stop_reason).toBe('content_filter')
  })
})

// ---------------------------------------------------------------------------
// 7. reasoning_content (DeepSeek) -> thinking block before text
// ---------------------------------------------------------------------------
describe('translateResponse — reasoning_content (DeepSeek)', () => {
  it('places a thinking block before the text block', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: 'The answer is 42.',
        reasoning_content: 'Let me think about this carefully...',
      },
    })
    const result = translateResponse(completion)
    expect(result.content).toEqual([
      { type: 'thinking', thinking: 'Let me think about this carefully...' },
      { type: 'text', text: 'The answer is 42.' },
    ])
  })

  it('handles thinking-only response (no text content)', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: null,
        reasoning_content: 'Deep thought...',
      },
    })
    const result = translateResponse(completion)
    expect(result.content).toEqual([
      { type: 'thinking', thinking: 'Deep thought...' },
      { type: 'text', text: '' },
    ])
  })
})

// ---------------------------------------------------------------------------
// 8. Empty/null content -> empty text block
// ---------------------------------------------------------------------------
describe('translateResponse — null/empty content', () => {
  it('produces an empty text block when content is null (tool-only response)', () => {
    const completion = makeCompletion({
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_z',
            type: 'function',
            function: { name: 'do_thing', arguments: '{}' },
          },
        ],
      },
      choice: { finish_reason: 'tool_calls' },
    })
    const result = translateResponse(completion)
    // tool_use block present; text block with empty string also present
    const textBlock = result.content.find((b: { type: string }) => b.type === 'text')
    expect(textBlock).toEqual({ type: 'text', text: '' })
  })

  it('produces an empty text block when content is empty string', () => {
    const completion = makeCompletion({
      message: { role: 'assistant', content: '' },
    })
    const result = translateResponse(completion)
    expect(result.content).toEqual([{ type: 'text', text: '' }])
  })
})

// ---------------------------------------------------------------------------
// 9. _request_id from OpenAI id
// ---------------------------------------------------------------------------
describe('translateResponse — _request_id', () => {
  it('copies id to _request_id', () => {
    const result = translateResponse(makeCompletion({ id: 'chatcmpl-xyz789' }))
    expect(result._request_id).toBe('chatcmpl-xyz789')
  })
})

// ---------------------------------------------------------------------------
// 10. usage token mapping
// ---------------------------------------------------------------------------
describe('translateResponse — usage mapping', () => {
  it('maps prompt_tokens -> input_tokens and completion_tokens -> output_tokens', () => {
    const result = translateResponse(
      makeCompletion({ usage: { prompt_tokens: 15, completion_tokens: 35, total_tokens: 50 } }),
    )
    expect(result.usage).toEqual({ input_tokens: 15, output_tokens: 35 })
  })
})

// ---------------------------------------------------------------------------
// 11. Missing usage field -> zeroes
// ---------------------------------------------------------------------------
describe('translateResponse — missing usage', () => {
  it('returns zero token counts when usage is absent', () => {
    const completion = makeCompletion()
    delete (completion as Record<string, unknown>).usage
    const result = translateResponse(completion)
    expect(result.usage).toEqual({ input_tokens: 0, output_tokens: 0 })
  })
})

// ---------------------------------------------------------------------------
// 12. Empty choices array -> error
// ---------------------------------------------------------------------------
describe('translateResponse — empty choices array', () => {
  it('throws on empty choices array', () => {
    expect(() => translateResponse({
      id: 'x', choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    } as any)).toThrow('no choices')
  })
})

// ---------------------------------------------------------------------------
// 13. Malformed tool_call arguments JSON -> graceful fallback
// ---------------------------------------------------------------------------
describe('translateResponse — malformed tool_call arguments JSON', () => {
  it('handles malformed tool_call arguments JSON', () => {
    const result = translateResponse({
      id: 'x',
      choices: [{
        message: { role: 'assistant', content: null, tool_calls: [{
          id: 'call_1', type: 'function', function: { name: 'test', arguments: 'not valid json' },
        }] },
        finish_reason: 'tool_calls',
      }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    } as any)
    const toolUse = result.content.find((b: any) => b.type === 'tool_use')
    expect(toolUse).toBeDefined()
    expect(toolUse.input).toBe('not valid json')
  })
})
