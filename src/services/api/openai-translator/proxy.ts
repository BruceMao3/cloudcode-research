// src/services/api/openai-translator/proxy.ts
//
// Creates a proxy object that implements the same interface the engine uses
// on the Anthropic client, backed by an OpenAI-compatible API. The engine
// calls beta.messages.create(), beta.messages.countTokens(), and models.list()
// — this proxy implements all three.

import { randomUUID } from 'node:crypto'
import OpenAI from 'openai'
import { translateRequest } from './request.js'
import { translateResponse } from './response.js'
import { translateStream } from './stream.js'
import { translateError } from './errors.js'
import { resolveModelInfo } from '../../config/wellKnownModels.js'

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export type OpenAIProxyConfig = {
  apiKey: string
  model: string
  baseURL?: string
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a proxy object shaped like an Anthropic client but backed by an
 * OpenAI-compatible API. The engine can use this interchangeably with a real
 * Anthropic client.
 */
export function createOpenAIProxy(config: OpenAIProxyConfig) {
  const openai = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
  })

  return {
    beta: {
      messages: {
        create: createMessageHandler(openai, config),
        countTokens: countTokensHandler(),
      },
    },
    models: {
      list: modelsListHandler(config),
    },
  }
}

// ---------------------------------------------------------------------------
// beta.messages.create
// ---------------------------------------------------------------------------

function createMessageHandler(openai: OpenAI, config: OpenAIProxyConfig) {
  // NOT async — returns a thenable with .withResponse() / .asResponse() so
  // callers can chain `create(params).withResponse()` the same way the real
  // Anthropic SDK's APIPromise works (the method must exist *before* await).
  return function create(params: any, options?: any) {
    const doWork = async () => {
      const isStreaming = params.stream === true

      // Override model to configured model
      const translatedParams = translateRequest({ ...params, model: config.model })

      try {
        if (isStreaming) {
          return await handleStreamingRequest(openai, translatedParams, options)
        } else {
          return await handleNonStreamingRequest(openai, translatedParams, options)
        }
      } catch (err: any) {
        // Translate OpenAI SDK errors to Anthropic APIError instances
        if (err?.status && err?.headers) {
          throw translateError(
            err.status,
            err.error ?? err.body ?? { error: { message: err.message } },
            err.headers instanceof Headers ? err.headers : new Headers(),
          )
        }
        // Non-SDK errors (network, etc) pass through
        throw err
      }
    }

    const promise = doWork()

    // Return a thenable with .withResponse() and .asResponse() attached
    return {
      then: (resolve: any, reject: any) => promise.then(resolve, reject),
      catch: (reject: any) => promise.catch(reject),
      finally: (cb: any) => promise.finally(cb),
      withResponse: async () => {
        const result = await promise
        if (result && typeof result === 'object' && 'withResponse' in result) {
          return (result as any).withResponse()
        }
        // For non-streaming, wrap in withResponse shape
        return { data: result, response: new Response(), request_id: (result as any)?._request_id ?? '' }
      },
      asResponse: async () => {
        const result = await promise
        if (result && typeof result === 'object' && 'asResponse' in result) {
          return (result as any).asResponse()
        }
        return { headers: new Headers() }
      },
    }
  }
}

// ---------------------------------------------------------------------------
// Non-streaming path
// ---------------------------------------------------------------------------

async function handleNonStreamingRequest(
  openai: OpenAI,
  translatedParams: any,
  options?: any,
) {
  const completion = await openai.chat.completions.create(
    { ...translatedParams, stream: false },
    buildOpenAIRequestOptions(options),
  )

  const requestId = (completion as any).id || `openai-${randomUUID()}`
  const translated = translateResponse(completion as any)
  translated._request_id = requestId

  // Engine sometimes chains .withResponse() and .asResponse() on
  // non-streaming results. We attach both as methods.
  const syntheticResponse = new Response(JSON.stringify(translated), {
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
  })

  const result = Object.assign(translated, {
    withResponse() {
      return {
        request_id: requestId,
        response: syntheticResponse,
        data: translated,
      }
    },
    asResponse() {
      return { headers: syntheticResponse.headers }
    },
  })

  return result
}

// ---------------------------------------------------------------------------
// Streaming path
// ---------------------------------------------------------------------------

async function handleStreamingRequest(
  openai: OpenAI,
  translatedParams: any,
  options?: any,
) {
  // Create an AbortController so the engine can cancel the HTTP stream via
  // stream.controller.abort(). Wire the caller's signal (if any) to ours so
  // both cancellation paths converge on the same controller.
  const abortController = new AbortController()
  if (options?.signal) {
    options.signal.addEventListener('abort', () => abortController.abort(), { once: true })
  }

  // Pass OUR controller's signal to the OpenAI SDK so abort() actually
  // cancels the underlying HTTP request.
  const openaiStream = await openai.chat.completions.create(
    { ...translatedParams, stream: true },
    { ...buildOpenAIRequestOptions(options), signal: abortController.signal },
  )

  // Translate the OpenAI stream into Anthropic-shaped events
  const anthropicStream = translateStream(openaiStream as any)

  // Try to read the request ID synchronously from the stream object.
  // NOTE: timing dependency — _request_id / id may not be populated until
  // after the first chunk is read (the OpenAI SDK resolves it lazily).
  // We seed a UUID fallback and let wrapStreamWithRequestId overwrite it
  // once the message_start event arrives with the real ID.
  let requestId: string =
    (openaiStream as any)._request_id ??
    (openaiStream as any).id ??
    `openai-${randomUUID()}`

  // Wrap the stream to capture the request ID from chunk data
  const wrappedStream = wrapStreamWithRequestId(
    anthropicStream,
    openaiStream,
    (id: string) => {
      requestId = id
    },
  )

  // Build the synthetic response
  const syntheticResponse = new Response(null, {
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
  })

  // The engine expects stream.controller.signal and stream.controller.abort()
  const streamResult = Object.assign(wrappedStream, {
    controller: abortController,
    withResponse() {
      return {
        request_id: requestId,
        response: syntheticResponse,
        data: streamResult,
      }
    },
  })

  return streamResult
}

// ---------------------------------------------------------------------------
// Stream wrapper — captures request ID and proxies abort
// ---------------------------------------------------------------------------

async function* wrapStreamWithRequestId(
  translatedStream: AsyncGenerator<any>,
  openaiStream: any,
  setRequestId: (id: string) => void,
): AsyncGenerator<any> {
  // Try to extract request ID from the underlying OpenAI stream response
  if (openaiStream?.response?.id) {
    setRequestId(openaiStream.response.id)
  }

  for await (const event of translatedStream) {
    // message_start events contain the message id — use it as request_id
    if (event.type === 'message_start' && event.message?.id) {
      // The message.id comes from the OpenAI completion id via translateStream
      if (event.message.id !== 'msg_stream') {
        setRequestId(event.message.id)
      }
    }
    yield event
  }
}

// ---------------------------------------------------------------------------
// beta.messages.countTokens — always throws
// ---------------------------------------------------------------------------

function countTokensHandler() {
  return async function countTokens(_params: any): Promise<never> {
    throw new Error(
      'countTokens is not supported by OpenAI-compatible providers. ' +
        'The engine will fall back to character-based estimation.',
    )
  }
}

// ---------------------------------------------------------------------------
// models.list — hardcoded async iterable
// ---------------------------------------------------------------------------

function modelsListHandler(config: OpenAIProxyConfig) {
  return function list(_params?: any) {
    return {
      [Symbol.asyncIterator]: async function* () {
        const info = resolveModelInfo(config.model)
        yield {
          id: config.model,
          display_name: config.model,
          max_input_tokens: info.maxInputTokens,
          max_tokens: info.maxOutputTokens,
          capabilities: {
            thinking: { types: { adaptive: { supported: false } } },
            image_input: { supported: true },
            structured_outputs: { supported: true },
          },
        }
      },
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildOpenAIRequestOptions(options?: any): any {
  if (!options) return undefined
  const result: any = {}
  if (options.signal) {
    result.signal = options.signal
  }
  if (options.timeout) {
    result.timeout = options.timeout
  }
  if (options.headers) {
    result.headers = options.headers
  }
  return Object.keys(result).length > 0 ? result : undefined
}
