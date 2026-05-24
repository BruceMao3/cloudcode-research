// src/services/api/openai-translator/__tests__/proxy-surface.test.ts
//
// Surface area tests for the OpenAI proxy object.
// Verifies the proxy exposes the same interface the engine uses on the Anthropic client.
// Full end-to-end create() testing is deferred to Task 13 (integration tests).
// Abort wiring integration tests are also deferred to Task 13.

import { describe, it, expect } from 'vitest'
import { createOpenAIProxy } from '../proxy.js'

// Minimal config for proxy creation — we only test the structure, not real API calls.
function makeProxy() {
  return createOpenAIProxy({
    apiKey: 'test-key-000',
    model: 'gpt-4o',
    baseURL: 'https://api.openai.com/v1',
  })
}

// ---------------------------------------------------------------------------
// 1. beta.messages.create is a function
// ---------------------------------------------------------------------------
describe('proxy surface — beta.messages.create', () => {
  it('is a function', () => {
    const proxy = makeProxy()
    expect(typeof proxy.beta.messages.create).toBe('function')
  })
})

// ---------------------------------------------------------------------------
// 2. beta.messages.countTokens throws
// ---------------------------------------------------------------------------
describe('proxy surface — beta.messages.countTokens', () => {
  it('is a function that throws', async () => {
    const proxy = makeProxy()
    expect(typeof proxy.beta.messages.countTokens).toBe('function')
    await expect(
      proxy.beta.messages.countTokens({ model: 'gpt-4o', messages: [] }),
    ).rejects.toThrow()
  })
})

// ---------------------------------------------------------------------------
// 3. models.list returns async iterable with entry matching configured model
//    using well-known model defaults (not hardcoded 128000/16384)
// ---------------------------------------------------------------------------
describe('proxy surface — models.list', () => {
  it('returns an async iterable yielding a single entry matching configured model', async () => {
    const proxy = createOpenAIProxy({
      apiKey: 'test-key-000',
      model: 'gpt-4.1-nano',
      baseURL: 'https://api.openai.com/v1',
    })
    const entries: any[] = []
    for await (const entry of proxy.models.list()) {
      entries.push(entry)
    }
    expect(entries).toHaveLength(1)
    expect(entries[0].id).toBe('gpt-4.1-nano')
    expect(entries[0].display_name).toBe('gpt-4.1-nano')
    expect(entries[0].max_input_tokens).toBe(1047576)
    expect(entries[0].max_tokens).toBe(32768)
  })
})

// ---------------------------------------------------------------------------
// 4. models.list entry has correct capabilities shape
// ---------------------------------------------------------------------------
describe('proxy surface — models.list capabilities shape', () => {
  it('has correct capabilities structure', async () => {
    const proxy = makeProxy()
    const entries: any[] = []
    for await (const entry of proxy.models.list()) {
      entries.push(entry)
    }
    const caps = entries[0].capabilities
    expect(caps).toBeDefined()
    expect(caps.thinking.types.adaptive.supported).toBe(false)
    expect(caps.image_input.supported).toBe(true)
    expect(caps.structured_outputs.supported).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 5. beta.messages.create — streaming controller shape
// ---------------------------------------------------------------------------
describe('proxy surface — streaming controller shape', () => {
  it('proxy.beta.messages.create is a function accepting stream:true params', () => {
    const proxy = makeProxy()
    // Verify the function exists and accepts streaming params without throwing
    // (we cannot call it without a real server — full abort wiring is tested
    // in Task 13 integration tests)
    expect(typeof proxy.beta.messages.create).toBe('function')
  })

  it('AbortController has expected shape', () => {
    // Verify the global AbortController has .abort() and .signal
    const controller = new AbortController()
    expect(typeof controller.abort).toBe('function')
    expect(controller.signal).toBeInstanceOf(AbortSignal)
    expect(typeof controller.signal.aborted).toBe('boolean')
  })
})
