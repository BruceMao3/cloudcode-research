// src/services/api/openai-translator/__tests__/request.test.ts
import { describe, it, expect } from 'vitest'
import { translateRequest, translateMessages } from '../request.js'

describe('translateRequest', () => {
  it('translates a basic text message', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: 'Hello' },
      ],
    })

    expect(result.model).toBe('claude-sonnet-4-20250514')
    expect(result.max_tokens).toBe(1024)
    expect(result.messages).toEqual([
      { role: 'user', content: 'Hello' },
    ])
  })

  it('translates system prompt from string', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: 'You are a helpful assistant.',
      messages: [
        { role: 'user', content: 'Hi' },
      ],
    })

    expect(result.messages[0]).toEqual({
      role: 'system',
      content: 'You are a helpful assistant.',
    })
    expect(result.messages[1]).toEqual({
      role: 'user',
      content: 'Hi',
    })
  })

  it('translates system prompt from content blocks and strips cache_control', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: [
        { type: 'text', text: 'System instructions.', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: ' More context.' },
      ],
      messages: [
        { role: 'user', content: 'Hi' },
      ],
    })

    expect(result.messages[0]).toEqual({
      role: 'system',
      content: 'System instructions. More context.',
    })
  })

  it('translates tools to OpenAI function format', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Use the tool' }],
      tools: [
        {
          name: 'get_weather',
          description: 'Get weather for a location',
          input_schema: {
            type: 'object' as const,
            properties: {
              location: { type: 'string' },
            },
            required: ['location'],
          },
        },
      ],
    })

    expect(result.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Get weather for a location',
          parameters: {
            type: 'object',
            properties: {
              location: { type: 'string' },
            },
            required: ['location'],
          },
        },
      },
    ])
  })

  it('translates tool_choice auto', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [{ name: 'foo', description: 'foo', input_schema: { type: 'object' as const, properties: {} } }],
      tool_choice: { type: 'auto' },
    })

    expect(result.tool_choice).toBe('auto')
  })

  it('translates tool_choice any to required', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [{ name: 'foo', description: 'foo', input_schema: { type: 'object' as const, properties: {} } }],
      tool_choice: { type: 'any' },
    })

    expect(result.tool_choice).toBe('required')
  })

  it('translates tool_choice specific tool', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [{ name: 'get_weather', description: 'foo', input_schema: { type: 'object' as const, properties: {} } }],
      tool_choice: { type: 'tool', name: 'get_weather' },
    })

    expect(result.tool_choice).toEqual({
      type: 'function',
      function: { name: 'get_weather' },
    })
  })

  it('translates stop_sequences to stop', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Hi' }],
      stop_sequences: ['STOP', 'END'],
    })

    expect(result.stop).toEqual(['STOP', 'END'])
  })

  it('strips thinking blocks from messages', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Let me think about this...' },
            { type: 'text', text: 'Here is my answer.' },
          ],
        },
        { role: 'user', content: 'Thanks' },
      ],
    })

    // The assistant message should only have the text content, thinking stripped
    const assistantMsg = result.messages[0] as any
    expect(assistantMsg.role).toBe('assistant')
    expect(assistantMsg.content).toBe('Here is my answer.')
  })

  it('translates base64 image to data URL', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'iVBORw0KGgo=',
              },
            },
          ],
        },
      ],
    })

    const userMsg = result.messages[0] as any
    expect(userMsg.content).toEqual([
      {
        type: 'image_url',
        image_url: {
          url: 'data:image/png;base64,iVBORw0KGgo=',
        },
      },
    ])
  })

  it('throws on PDF/document content', () => {
    expect(() =>
      translateRequest({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1024,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'document',
                source: {
                  type: 'base64',
                  media_type: 'application/pdf',
                  data: 'JVBERi0=',
                },
              },
            ],
          },
        ],
      }),
    ).toThrow(/PDF|document/i)
  })

  it('strips cache_control from content blocks', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hello', cache_control: { type: 'ephemeral' } },
          ],
        },
      ],
    })

    const userMsg = result.messages[0] as any
    // Should be simplified to just string since there's only one text block
    expect(userMsg.content).toBe('Hello')
  })

  it('translates assistant message with tool_use to tool_calls', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: 'What is the weather?' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Let me check the weather.' },
            {
              type: 'tool_use',
              id: 'toolu_01abc',
              name: 'get_weather',
              input: { location: 'San Francisco' },
            },
          ],
        },
      ],
    })

    const assistantMsg = result.messages[1] as any
    expect(assistantMsg.role).toBe('assistant')
    expect(assistantMsg.content).toBe('Let me check the weather.')
    expect(assistantMsg.tool_calls).toEqual([
      {
        id: 'toolu_01abc',
        type: 'function',
        function: {
          name: 'get_weather',
          arguments: JSON.stringify({ location: 'San Francisco' }),
        },
      },
    ])
  })

  it('handles assistant message with only tool_use blocks (no text)', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: 'What is the weather?' },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_01abc',
              name: 'get_weather',
              input: { location: 'SF' },
            },
          ],
        },
      ],
    })

    const assistantMsg = result.messages[1] as any
    expect(assistantMsg.role).toBe('assistant')
    expect(assistantMsg.content).toBeNull()
    expect(assistantMsg.tool_calls).toHaveLength(1)
  })

  it('does not include tools/tool_choice when not provided', () => {
    const result = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(result.tools).toBeUndefined()
    expect(result.tool_choice).toBeUndefined()
  })
})

describe('translateMessages', () => {
  it('handles a simple conversation', () => {
    const messages = translateMessages([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!' },
    ])

    expect(messages).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there!' },
    ])
  })

  it('handles user message with mixed text and image blocks', () => {
    const messages = translateMessages([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at this:' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/jpeg',
              data: '/9j/4AAQ',
            },
          },
        ],
      },
    ])

    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at this:' },
          {
            type: 'image_url',
            image_url: {
              url: 'data:image/jpeg;base64,/9j/4AAQ',
            },
          },
        ],
      },
    ])
  })
})

describe('redacted_thinking and URL image edge cases', () => {
  it('strips redacted_thinking blocks from messages', () => {
    const result = translateRequest({
      model: 'x', max_tokens: 1,
      messages: [{
        role: 'assistant',
        content: [
          { type: 'redacted_thinking', data: 'encrypted-data' },
          { type: 'text', text: 'Answer' },
        ],
      }],
    })
    const msg = result.messages.find((m: any) => m.role === 'assistant')
    expect(msg.content).toBe('Answer')
  })

  it('throws on URL image source type', () => {
    expect(() => translateRequest({
      model: 'x', max_tokens: 1,
      messages: [{
        role: 'user',
        content: [{ type: 'image', source: { type: 'url', url: 'https://example.com/img.png' } }],
      }],
    })).toThrow()
  })
})
