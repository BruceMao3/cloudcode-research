// src/services/api/openai-translator/errors.ts
//
// Translates OpenAI errors to real @anthropic-ai/sdk APIError instances.
// The engine has 66+ `instanceof APIError` checks — errors MUST be real SDK instances.

import { APIError } from '@anthropic-ai/sdk'

// ---------------------------------------------------------------------------
// OpenAI rate limit header -> Anthropic rate limit header mapping
// ---------------------------------------------------------------------------

const HEADER_MAP: Record<string, string> = {
  'x-ratelimit-limit-requests': 'anthropic-ratelimit-requests-limit',
  'x-ratelimit-remaining-requests': 'anthropic-ratelimit-requests-remaining',
  'x-ratelimit-reset-requests': 'anthropic-ratelimit-requests-reset',
  'x-ratelimit-limit-tokens': 'anthropic-ratelimit-tokens-limit',
  'x-ratelimit-remaining-tokens': 'anthropic-ratelimit-tokens-remaining',
  'x-ratelimit-reset-tokens': 'anthropic-ratelimit-tokens-reset',
  'retry-after': 'retry-after',
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Translate a set of OpenAI response headers to Anthropic-named rate limit headers.
 * Headers that have no OpenAI equivalent (e.g. anthropic-ratelimit-unified-*) are
 * omitted — the engine null-checks them.
 */
export function translateHeaders(openaiHeaders: Headers): Headers {
  const result = new Headers()

  for (const [openaiKey, anthropicKey] of Object.entries(HEADER_MAP)) {
    const value = openaiHeaders.get(openaiKey)
    if (value !== null) {
      result.set(anthropicKey, value)
    }
  }

  return result
}

/**
 * Rewrite known OpenAI error message patterns to contain the keywords the
 * engine's error-handling logic looks for in Anthropic error messages.
 *
 * Unknown messages are returned unchanged.
 */
export function normalizeErrorMessage(message: string): string {
  if (!message) return message

  // Context length exceeded -> engine looks for 'prompt is too long'
  if (
    message.includes('maximum context length') ||
    message.includes('context_length_exceeded')
  ) {
    return `prompt is too long: ${message}`
  }

  // Server error -> engine looks for '"type":"overloaded_error"' (overload handling)
  if (message.includes('server_error') || message.includes('The server had an error')) {
    return `{"type":"overloaded_error"}: ${message}`
  }

  // Rate limit -> engine looks for 'rate_limit_error'
  if (message.includes('rate_limit_exceeded')) {
    return `rate_limit_error: ${message}`
  }

  // Content filter -> engine looks for 'content_policy'
  if (message.includes('content_filter') || message.includes('content_policy_violation')) {
    return `content_policy: ${message}`
  }

  return message
}

/**
 * Create a real @anthropic-ai/sdk APIError instance from an OpenAI error response.
 *
 * @param status  HTTP status code from the OpenAI response
 * @param body    Parsed JSON body from the OpenAI response
 * @param headers Raw Headers from the OpenAI response (will be translated)
 * @returns       A real APIError (instanceof check passes)
 */
export function translateError(
  status: number,
  body: any,
  openaiHeaders: Headers,
): APIError {
  const rawMessage = body?.error?.message ?? (typeof body === 'string' ? body : JSON.stringify(body))
  const normalizedMessage = normalizeErrorMessage(rawMessage)
  const translatedHeaders = translateHeaders(openaiHeaders)

  // Put normalized message at body top level so APIError.makeMessage uses it
  // rather than the original body.message (which would ignore normalizedMessage).
  const bodyForGenerate =
    typeof body === 'object' && body !== null
      ? { ...body, message: normalizedMessage }
      : body

  // Use APIError.generate so we get the right subclass (RateLimitError,
  // AuthenticationError, etc.) — all of which pass `instanceof APIError`.
  return APIError.generate(status, bodyForGenerate, normalizedMessage, translatedHeaders)
}
