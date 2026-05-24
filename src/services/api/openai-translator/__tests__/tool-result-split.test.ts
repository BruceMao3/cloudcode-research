// src/services/api/openai-translator/__tests__/tool-result-split.test.ts
import { describe, it, expect } from 'vitest'
import { translateMessages } from '../request.js'

describe('tool_result splitting', () => {
  it('splits pure tool_result blocks into separate role:tool messages', () => {
    const messages = translateMessages([
      { role: 'user', content: 'What is the weather?' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01',
            name: 'get_weather',
            input: { location: 'SF' },
          },
          {
            type: 'tool_use',
            id: 'toolu_02',
            name: 'get_weather',
            input: { location: 'NY' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_01',
            content: 'Sunny, 72F',
          },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_02',
            content: 'Cloudy, 55F',
          },
        ],
      },
    ])

    // After the assistant message, we should have two tool messages
    expect(messages[1]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'toolu_01',
          type: 'function',
          function: {
            name: 'get_weather',
            arguments: JSON.stringify({ location: 'SF' }),
          },
        },
        {
          id: 'toolu_02',
          type: 'function',
          function: {
            name: 'get_weather',
            arguments: JSON.stringify({ location: 'NY' }),
          },
        },
      ],
    })

    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_01',
      content: 'Sunny, 72F',
    })

    expect(messages[3]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_02',
      content: 'Cloudy, 55F',
    })

    // No extra user message since there was no text/image content
    expect(messages).toHaveLength(4)
  })

  it('splits tool_result mixed with text in user message (tools first, user text after)', () => {
    const messages = translateMessages([
      { role: 'user', content: 'Check weather' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01',
            name: 'get_weather',
            input: { location: 'SF' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_01',
            content: 'Sunny, 72F',
          },
          {
            type: 'text',
            text: 'Thanks! What about tomorrow?',
          },
        ],
      },
    ])

    // tool message immediately follows assistant
    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_01',
      content: 'Sunny, 72F',
    })

    // user message with remaining text follows tool messages
    expect(messages[3]).toEqual({
      role: 'user',
      content: 'Thanks! What about tomorrow?',
    })

    expect(messages).toHaveLength(4)
  })

  it('handles empty tool_result content', () => {
    const messages = translateMessages([
      { role: 'user', content: 'Do something' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01',
            name: 'run_command',
            input: { cmd: 'ls' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_01',
            content: '',
          },
        ],
      },
    ])

    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_01',
      content: '',
    })
  })

  it('handles tool_result with is_error flag', () => {
    const messages = translateMessages([
      { role: 'user', content: 'Do something' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01',
            name: 'run_command',
            input: { cmd: 'bad_cmd' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_01',
            is_error: true,
            content: 'Command not found: bad_cmd',
          },
        ],
      },
    ])

    // Error results should include error indication in content
    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_01',
      content: 'ERROR: Command not found: bad_cmd',
    })
  })

  it('handles tool_result with content blocks array', () => {
    const messages = translateMessages([
      { role: 'user', content: 'Do something' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01',
            name: 'analyze',
            input: {},
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_01',
            content: [
              { type: 'text', text: 'Result line 1' },
              { type: 'text', text: 'Result line 2' },
            ],
          },
        ],
      },
    ])

    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_01',
      content: 'Result line 1\nResult line 2',
    })
  })

  it('handles is_error with empty content', () => {
    const result = translateMessages([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'bash', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '', is_error: true }] },
    ])
    expect(result[1].content).toBe('ERROR: (no details)')
  })

  it('handles tool_result with image blocks mixed with text in user message', () => {
    const messages = translateMessages([
      { role: 'user', content: 'Analyze image' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01',
            name: 'screenshot',
            input: {},
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_01',
            content: 'Screenshot captured',
          },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'iVBORw0KGgo=',
            },
          },
          {
            type: 'text',
            text: 'Here is the screenshot, what do you see?',
          },
        ],
      },
    ])

    // Tool message first
    expect(messages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_01',
      content: 'Screenshot captured',
    })

    // Then user message with remaining image + text
    expect(messages[3]).toEqual({
      role: 'user',
      content: [
        {
          type: 'image_url',
          image_url: {
            url: 'data:image/png;base64,iVBORw0KGgo=',
          },
        },
        {
          type: 'text',
          text: 'Here is the screenshot, what do you see?',
        },
      ],
    })
  })
})
