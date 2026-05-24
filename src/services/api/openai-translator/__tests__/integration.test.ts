// src/services/api/openai-translator/__tests__/integration.test.ts
//
// Gated integration tests that make real API calls to verify the full
// translation pipeline works end-to-end.
//
// Gate: only runs when INTEGRATION_TEST=1 is set.
// Requires: OPENAI_API_KEY environment variable.
//
// Run with:
//   INTEGRATION_TEST=1 node --experimental-vm-modules node_modules/.bin/vitest run \
//     src/services/api/openai-translator/__tests__/integration.test.ts

import { describe, it, expect } from 'vitest'
import { createOpenAIProxy } from '../proxy.js'

// ---------------------------------------------------------------------------
// Gate: skip entire suite unless INTEGRATION_TEST=1
// ---------------------------------------------------------------------------

describe.skipIf(!process.env.INTEGRATION_TEST)('OpenAI translator integration', () => {
  // ---------------------------------------------------------------------------
  // 1. Basic chat completion (non-streaming)
  // ---------------------------------------------------------------------------

  it('basic chat completion returns Anthropic-shaped response', async () => {
    const proxy = createOpenAIProxy({
      apiKey: process.env.OPENAI_API_KEY!,
      baseURL: 'https://api.openai.com/v1',
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    })

    const response = await proxy.beta.messages.create({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      max_tokens: 50,
      messages: [{ role: 'user', content: 'Say "hello" and nothing else.' }],
    })

    expect(response.content[0].type).toBe('text')
    expect(response.stop_reason).toBe('end_turn')
    expect(response.usage.input_tokens).toBeGreaterThan(0)
    expect(response._request_id).toBeTruthy()
  }, 30_000)

  // ---------------------------------------------------------------------------
  // 2. Streaming chat completion
  // ---------------------------------------------------------------------------

  it('streaming chat completion yields Anthropic SSE event types', async () => {
    const proxy = createOpenAIProxy({
      apiKey: process.env.OPENAI_API_KEY!,
      baseURL: 'https://api.openai.com/v1',
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    })

    const streamResult = await proxy.beta.messages.create(
      {
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        max_tokens: 50,
        messages: [{ role: 'user', content: 'Say "hi"' }],
        stream: true,
      },
      {},
    ).withResponse()

    expect(streamResult.request_id).toBeTruthy()

    const events: any[] = []
    for await (const event of streamResult.data) {
      events.push(event)
    }

    expect(events.some((e) => e.type === 'message_start')).toBe(true)
    expect(events.some((e) => e.type === 'content_block_delta')).toBe(true)
    expect(events.some((e) => e.type === 'message_stop')).toBe(true)
  }, 30_000)

  // ---------------------------------------------------------------------------
  // 3. Tool call
  // ---------------------------------------------------------------------------

  it('tool call returns tool_use stop_reason with input arguments', async () => {
    const proxy = createOpenAIProxy({
      apiKey: process.env.OPENAI_API_KEY!,
      baseURL: 'https://api.openai.com/v1',
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    })

    const response = await proxy.beta.messages.create({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      max_tokens: 200,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      tools: [
        {
          name: 'get_weather',
          description: 'Get weather for a city',
          input_schema: {
            type: 'object',
            properties: { city: { type: 'string' } },
            required: ['city'],
          },
        },
      ],
      tool_choice: { type: 'tool', name: 'get_weather' },
    })

    expect(response.stop_reason).toBe('tool_use')
    const toolUse = response.content.find((b: any) => b.type === 'tool_use')
    expect(toolUse).toBeDefined()
    expect(toolUse.name).toBe('get_weather')
    expect(toolUse.input).toHaveProperty('city')
  }, 30_000)
})
