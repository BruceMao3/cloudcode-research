// src/services/api/openai-translator/__tests__/errors.test.ts
import { describe, it, expect } from 'vitest'
import { APIError } from '@anthropic-ai/sdk'
import { translateError, normalizeErrorMessage, translateHeaders } from '../errors.js'

// ---------------------------------------------------------------------------
// 1. translateHeaders — maps all 6 OpenAI rate-limit headers to Anthropic names
// ---------------------------------------------------------------------------
describe('translateHeaders — rate limit header mapping', () => {
  it('maps all 6 OpenAI rate-limit headers to Anthropic equivalents', () => {
    const openaiHeaders = new Headers({
      'x-ratelimit-limit-requests': '1000',
      'x-ratelimit-remaining-requests': '999',
      'x-ratelimit-reset-requests': '2024-01-01T00:00:01Z',
      'x-ratelimit-limit-tokens': '100000',
      'x-ratelimit-remaining-tokens': '99000',
      'x-ratelimit-reset-tokens': '2024-01-01T00:00:01Z',
    })

    const result = translateHeaders(openaiHeaders)

    expect(result.get('anthropic-ratelimit-requests-limit')).toBe('1000')
    expect(result.get('anthropic-ratelimit-requests-remaining')).toBe('999')
    expect(result.get('anthropic-ratelimit-requests-reset')).toBe('2024-01-01T00:00:01Z')
    expect(result.get('anthropic-ratelimit-tokens-limit')).toBe('100000')
    expect(result.get('anthropic-ratelimit-tokens-remaining')).toBe('99000')
    expect(result.get('anthropic-ratelimit-tokens-reset')).toBe('2024-01-01T00:00:01Z')
  })

  it('passes through retry-after header unchanged', () => {
    const openaiHeaders = new Headers({ 'retry-after': '30' })
    const result = translateHeaders(openaiHeaders)
    expect(result.get('retry-after')).toBe('30')
  })

  it('omits headers that have no OpenAI source', () => {
    const openaiHeaders = new Headers()
    const result = translateHeaders(openaiHeaders)
    expect(result.get('anthropic-ratelimit-requests-limit')).toBeNull()
    expect(result.get('anthropic-ratelimit-unified-requests-limit')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 2. normalizeErrorMessage — rewrites known OpenAI error patterns
// ---------------------------------------------------------------------------
describe('normalizeErrorMessage — context length', () => {
  it('rewrites "maximum context length" to contain "prompt is too long"', () => {
    const msg = 'This model has a maximum context length of 8192 tokens.'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('prompt is too long')
    expect(result).toContain(msg)
  })

  it('rewrites "context_length_exceeded" to contain "prompt is too long"', () => {
    const msg = 'context_length_exceeded: too many tokens'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('prompt is too long')
    expect(result).toContain(msg)
  })
})

describe('normalizeErrorMessage — server error / overloaded', () => {
  it('rewrites "server_error" to contain overloaded_error JSON key', () => {
    const msg = 'server_error: internal failure'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('"type":"overloaded_error"')
    expect(result).toContain(msg)
  })

  it('rewrites "The server had an error" to contain overloaded_error JSON key', () => {
    const msg = 'The server had an error processing your request.'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('"type":"overloaded_error"')
    expect(result).toContain(msg)
  })
})

describe('normalizeErrorMessage — rate limit', () => {
  it('rewrites "rate_limit_exceeded" to contain "rate_limit_error"', () => {
    const msg = 'rate_limit_exceeded: you have exceeded your rate limit'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('rate_limit_error')
    expect(result).toContain(msg)
  })
})

describe('normalizeErrorMessage — content filter', () => {
  it('rewrites "content_filter" to contain "content_policy"', () => {
    const msg = 'content_filter: the response was filtered'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('content_policy')
    expect(result).toContain(msg)
  })

  it('rewrites "content_policy_violation" to contain "content_policy"', () => {
    const msg = 'content_policy_violation: your request violates our policy'
    const result = normalizeErrorMessage(msg)
    expect(result).toContain('content_policy')
    expect(result).toContain(msg)
  })
})

describe('normalizeErrorMessage — unknown messages pass through', () => {
  it('returns unknown messages unchanged', () => {
    const msg = 'Something completely unknown happened.'
    const result = normalizeErrorMessage(msg)
    expect(result).toBe(msg)
  })

  it('returns empty string unchanged', () => {
    expect(normalizeErrorMessage('')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// 3. translateError — returns real APIError instances
// ---------------------------------------------------------------------------
describe('translateError — instanceof checks', () => {
  it('returns an instance of APIError', () => {
    const error = translateError(429, { error: { message: 'rate_limit_exceeded' } }, new Headers())
    expect(error).toBeInstanceOf(APIError)
  })

  it('returns 401 APIError with correct status', () => {
    const error = translateError(401, { error: { message: 'Unauthorized' } }, new Headers())
    expect(error).toBeInstanceOf(APIError)
    expect(error.status).toBe(401)
  })

  it('returns 429 APIError with correct status', () => {
    const error = translateError(429, { error: { message: 'rate_limit_exceeded' } }, new Headers())
    expect(error).toBeInstanceOf(APIError)
    expect(error.status).toBe(429)
  })
})

describe('translateError — header translation', () => {
  it('429 error has translated rate limit headers', () => {
    const openaiHeaders = new Headers({
      'x-ratelimit-limit-requests': '500',
      'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-reset-requests': '2024-01-01T00:00:05Z',
      'x-ratelimit-limit-tokens': '50000',
      'x-ratelimit-remaining-tokens': '0',
      'x-ratelimit-reset-tokens': '2024-01-01T00:00:05Z',
    })

    const error = translateError(429, { error: { message: 'rate_limit_exceeded' } }, openaiHeaders)
    expect(error).toBeInstanceOf(APIError)
    expect(error.headers?.get('anthropic-ratelimit-requests-limit')).toBe('500')
    expect(error.headers?.get('anthropic-ratelimit-requests-remaining')).toBe('0')
    expect(error.headers?.get('anthropic-ratelimit-tokens-limit')).toBe('50000')
    expect(error.headers?.get('anthropic-ratelimit-tokens-remaining')).toBe('0')
  })
})

describe('translateError — message normalization', () => {
  it('400 context_length_exceeded body has normalized message', () => {
    const body = { error: { message: 'context_length_exceeded: prompt is too long for model' } }
    const error = translateError(400, body, new Headers())
    expect(error).toBeInstanceOf(APIError)
    expect(error.message).toContain('prompt is too long')
  })

  it('translateError 500 server_error: error.message contains overloaded_error', () => {
    const err = translateError(500, { error: { message: 'The server had an error' } }, new Headers())
    expect(err.message).toContain('"type":"overloaded_error"')
  })

  it('translateError 400 context_length: error.message contains prompt is too long', () => {
    const err = translateError(400, { error: { message: 'maximum context length is 128000' } }, new Headers())
    expect(err.message).toContain('prompt is too long')
  })

  it('translateError 429 rate_limit: error.message contains rate_limit_error', () => {
    const err = translateError(429, { error: { message: 'rate_limit_exceeded' } }, new Headers())
    expect(err.message).toContain('rate_limit_error')
  })
})
