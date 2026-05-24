// src/services/api/openai-translator/__tests__/roundtrip.test.ts
//
// Roundtrip tests: verify the full translation chain
//   Anthropic request → OpenAI request → (simulated OpenAI response) → Anthropic response

import { describe, it, expect } from 'vitest'
import { translateRequest, translateMessages } from '../request.js'
import { translateResponse } from '../response.js'

// ---------------------------------------------------------------------------
// Helper: build a minimal OpenAI ChatCompletion from a message override
// ---------------------------------------------------------------------------
function makeOpenAICompletion(
  messageOverride: Record<string, unknown>,
  finishReason = 'stop',
  usageOverride = { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
) {
  return {
    id: 'chatcmpl-roundtrip-test',
    object: 'chat.completion',
    created: 1700000000,
    model: 'gpt-4o',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          tool_calls: undefined,
          ...messageOverride,
        },
        finish_reason: finishReason,
      },
    ],
    usage: usageOverride,
  }
}

// ---------------------------------------------------------------------------
// 1. Basic text conversation roundtrip
// ---------------------------------------------------------------------------
describe('roundtrip — basic text conversation', () => {
  it('translates a system+user request and recovers text response', () => {
    // Step 1: Translate Anthropic request → OpenAI request
    const openaiRequest = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: 'You are a helpful assistant.',
      messages: [
        { role: 'user', content: 'What is the capital of France?' },
      ],
    })

    // Verify OpenAI request shape
    expect(openaiRequest.messages).toHaveLength(2)
    expect(openaiRequest.messages[0]).toEqual({
      role: 'system',
      content: 'You are a helpful assistant.',
    })
    expect(openaiRequest.messages[1]).toEqual({
      role: 'user',
      content: 'What is the capital of France?',
    })

    // Step 2: Simulate OpenAI text response
    const simulatedOpenAIResponse = makeOpenAICompletion(
      { content: 'The capital of France is Paris.' },
      'stop',
      { prompt_tokens: 25, completion_tokens: 10, total_tokens: 35 },
    )

    // Step 3: Translate OpenAI response → Anthropic response
    const anthropicResponse = translateResponse(simulatedOpenAIResponse)

    // Verify Anthropic response shape
    expect(anthropicResponse.role).toBe('assistant')
    expect(anthropicResponse.stop_reason).toBe('end_turn')
    expect(anthropicResponse.content).toEqual([
      { type: 'text', text: 'The capital of France is Paris.' },
    ])
    expect(anthropicResponse.usage).toEqual({
      input_tokens: 25,
      output_tokens: 10,
    })
  })

  it('preserves multi-turn conversation messages through request translation', () => {
    const openaiRequest = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
        { role: 'user', content: 'How are you?' },
      ],
    })

    expect(openaiRequest.messages).toHaveLength(3)
    expect(openaiRequest.messages[0]).toEqual({ role: 'user', content: 'Hello' })
    expect(openaiRequest.messages[1]).toEqual({ role: 'assistant', content: 'Hi there!' })
    expect(openaiRequest.messages[2]).toEqual({ role: 'user', content: 'How are you?' })
  })
})

// ---------------------------------------------------------------------------
// 2. Tool call roundtrip
// ---------------------------------------------------------------------------
describe('roundtrip — tool calls', () => {
  it('translates tools then recovers tool_use blocks from response', () => {
    // Step 1: Translate Anthropic request with tools → OpenAI request
    const openaiRequest = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: "What's the weather in Tokyo?" }],
      tools: [
        {
          name: 'get_weather',
          description: 'Get the current weather for a location',
          input_schema: {
            type: 'object',
            properties: {
              location: { type: 'string', description: 'City name' },
              unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
            },
            required: ['location'],
          },
        },
      ],
    })

    // Verify OpenAI function format
    expect(openaiRequest.tools).toHaveLength(1)
    expect(openaiRequest.tools![0]).toEqual({
      type: 'function',
      function: {
        name: 'get_weather',
        description: 'Get the current weather for a location',
        parameters: {
          type: 'object',
          properties: {
            location: { type: 'string', description: 'City name' },
            unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
          },
          required: ['location'],
        },
      },
    })

    // Step 2: Simulate OpenAI tool_calls response
    const simulatedOpenAIResponse = makeOpenAICompletion(
      {
        content: null,
        tool_calls: [
          {
            id: 'call_abc123',
            type: 'function',
            function: {
              name: 'get_weather',
              arguments: JSON.stringify({ location: 'Tokyo', unit: 'celsius' }),
            },
          },
        ],
      },
      'tool_calls',
    )

    // Step 3: Translate OpenAI response → Anthropic response
    const anthropicResponse = translateResponse(simulatedOpenAIResponse)

    // Verify Anthropic response has tool_use blocks
    expect(anthropicResponse.stop_reason).toBe('tool_use')
    const toolUseBlocks = anthropicResponse.content.filter((b) => b.type === 'tool_use')
    expect(toolUseBlocks).toHaveLength(1)
    expect(toolUseBlocks[0]).toEqual({
      type: 'tool_use',
      id: 'call_abc123',
      name: 'get_weather',
      input: { location: 'Tokyo', unit: 'celsius' },
    })
  })

  it('translates tool_result follow-up user message into role:tool messages', () => {
    // After receiving a tool_use response, the user sends back tool results.
    // These must be split into role:tool messages in OpenAI format.
    const followUpMessages = translateMessages([
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_abc123',
            content: 'The weather in Tokyo is 22°C and sunny.',
          },
        ],
      },
    ])

    // Verify: tool_result is converted to a role:tool message
    expect(followUpMessages).toHaveLength(1)
    expect(followUpMessages[0]).toEqual({
      role: 'tool',
      tool_call_id: 'call_abc123',
      content: 'The weather in Tokyo is 22°C and sunny.',
    })
  })

  it('splits mixed tool_result + text user message into role:tool + role:user messages', () => {
    const messages = translateMessages([
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_001',
            content: 'Result data here.',
          },
          {
            type: 'text',
            text: 'Also, can you explain this?',
          },
        ],
      },
    ])

    // tool message comes first, user message comes after
    expect(messages).toHaveLength(2)
    expect(messages[0]).toEqual({
      role: 'tool',
      tool_call_id: 'call_001',
      content: 'Result data here.',
    })
    expect(messages[1]).toEqual({
      role: 'user',
      content: 'Also, can you explain this?',
    })
  })

  it('handles multiple tool results in a single user message', () => {
    const messages = translateMessages([
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_001',
            content: 'Result A',
          },
          {
            type: 'tool_result',
            tool_use_id: 'call_002',
            content: 'Result B',
          },
        ],
      },
    ])

    expect(messages).toHaveLength(2)
    expect(messages[0]).toEqual({
      role: 'tool',
      tool_call_id: 'call_001',
      content: 'Result A',
    })
    expect(messages[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_002',
      content: 'Result B',
    })
  })
})

// ---------------------------------------------------------------------------
// 3. Image conversation roundtrip
// ---------------------------------------------------------------------------
describe('roundtrip — image conversation', () => {
  it('translates base64 image to data URL in OpenAI request and recovers response', () => {
    const IMAGE_DATA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const MEDIA_TYPE = 'image/png'

    // Step 1: Translate Anthropic request with base64 image → OpenAI request
    const openaiRequest = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is in this image?' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: MEDIA_TYPE,
                data: IMAGE_DATA,
              },
            },
          ],
        },
      ],
    })

    // Verify data URL in OpenAI request
    expect(openaiRequest.messages).toHaveLength(1)
    const userMsg = openaiRequest.messages[0] as any
    expect(userMsg.role).toBe('user')
    expect(Array.isArray(userMsg.content)).toBe(true)
    expect(userMsg.content).toHaveLength(2)
    expect(userMsg.content[0]).toEqual({ type: 'text', text: 'What is in this image?' })
    expect(userMsg.content[1]).toEqual({
      type: 'image_url',
      image_url: {
        url: `data:${MEDIA_TYPE};base64,${IMAGE_DATA}`,
      },
    })

    // Step 2: Simulate OpenAI response describing the image
    const simulatedOpenAIResponse = makeOpenAICompletion(
      { content: 'This image shows a single black pixel on a white background.' },
      'stop',
    )

    // Step 3: Translate response → Anthropic response; verify roundtrip intact
    const anthropicResponse = translateResponse(simulatedOpenAIResponse)

    expect(anthropicResponse.role).toBe('assistant')
    expect(anthropicResponse.stop_reason).toBe('end_turn')
    expect(anthropicResponse.content).toEqual([
      { type: 'text', text: 'This image shows a single black pixel on a white background.' },
    ])
  })

  it('preserves image alongside text in a multi-part user message', () => {
    const openaiRequest = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 512,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this:' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQ==' },
            },
          ],
        },
      ],
    })

    const userMsg = openaiRequest.messages[0] as any
    // Content must be an array (not simplified to string) since there is an image
    expect(Array.isArray(userMsg.content)).toBe(true)
    const imagePart = userMsg.content.find((p: any) => p.type === 'image_url')
    expect(imagePart).toBeDefined()
    expect(imagePart.image_url.url).toBe('data:image/jpeg;base64,/9j/4AAQ==')
  })
})

// ---------------------------------------------------------------------------
// 4. Full end-to-end tool call conversation (request → response → follow-up)
// ---------------------------------------------------------------------------
describe('roundtrip — full tool call conversation flow', () => {
  it('handles the complete cycle: user ask → tool_use → tool_result → final answer', () => {
    // Turn 1: User asks a question
    const turn1Request = translateRequest({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Calculate 2 + 2 for me.' }],
      tools: [
        {
          name: 'calculate',
          description: 'Perform arithmetic',
          input_schema: {
            type: 'object',
            properties: { expression: { type: 'string' } },
            required: ['expression'],
          },
        },
      ],
    })

    expect(turn1Request.messages[0]).toEqual({ role: 'user', content: 'Calculate 2 + 2 for me.' })

    // Simulate OpenAI responds with a tool call
    const turn1Response = translateResponse(
      makeOpenAICompletion(
        {
          content: null,
          tool_calls: [
            {
              id: 'call_calc_01',
              type: 'function',
              function: { name: 'calculate', arguments: '{"expression":"2+2"}' },
            },
          ],
        },
        'tool_calls',
      ),
    )

    expect(turn1Response.stop_reason).toBe('tool_use')
    const toolUse = turn1Response.content.find((b) => b.type === 'tool_use') as any
    expect(toolUse.name).toBe('calculate')
    expect(toolUse.input).toEqual({ expression: '2+2' })

    // Turn 2: User sends back the tool result
    const turn2Messages = translateMessages([
      // Echo back the assistant message first (as history)
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'call_calc_01',
            name: 'calculate',
            input: { expression: '2+2' },
          },
        ],
      },
      // Then the tool result from user
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_calc_01',
            content: '4',
          },
        ],
      },
    ])

    // Assistant message becomes assistant with tool_calls
    expect(turn2Messages[0]).toMatchObject({ role: 'assistant' })
    const assistantMsg = turn2Messages[0] as any
    expect(assistantMsg.tool_calls).toHaveLength(1)
    expect(assistantMsg.tool_calls[0].function.name).toBe('calculate')

    // Tool result becomes role:tool
    expect(turn2Messages[1]).toEqual({
      role: 'tool',
      tool_call_id: 'call_calc_01',
      content: '4',
    })

    // Simulate final OpenAI text response
    const turn2Response = translateResponse(
      makeOpenAICompletion({ content: '2 + 2 = 4.' }, 'stop'),
    )

    expect(turn2Response.stop_reason).toBe('end_turn')
    expect(turn2Response.content).toEqual([{ type: 'text', text: '2 + 2 = 4.' }])
  })
})
