// src/services/config/wellKnownModels.ts

export interface ModelInfo {
  maxInputTokens: number
  maxOutputTokens: number
}

export const WELL_KNOWN_MODELS: Record<string, ModelInfo> = {
  'claude-opus-4-6':   { maxInputTokens: 200000, maxOutputTokens: 128000 },
  'claude-sonnet-4-6': { maxInputTokens: 200000, maxOutputTokens: 64000 },
  'claude-haiku-4-5':  { maxInputTokens: 200000, maxOutputTokens: 64000 },
  'gpt-4o':            { maxInputTokens: 128000, maxOutputTokens: 16384 },
  'gpt-4o-mini':       { maxInputTokens: 128000, maxOutputTokens: 16384 },
  'gpt-4.1':           { maxInputTokens: 1047576, maxOutputTokens: 32768 },
  'gpt-4.1-mini':      { maxInputTokens: 1047576, maxOutputTokens: 32768 },
  'gpt-4.1-nano':      { maxInputTokens: 1047576, maxOutputTokens: 16384 },
  'o3-mini':           { maxInputTokens: 200000, maxOutputTokens: 100000 },
  'deepseek-chat':     { maxInputTokens: 65536, maxOutputTokens: 8192 },
  'deepseek-coder':    { maxInputTokens: 65536, maxOutputTokens: 8192 },
  'qwen2.5-coder:32b': { maxInputTokens: 32768, maxOutputTokens: 8192 },
  'llama3.1:70b':      { maxInputTokens: 131072, maxOutputTokens: 4096 },
  'codellama:34b':     { maxInputTokens: 16384, maxOutputTokens: 4096 },
}

const DEFAULT_MODEL_INFO: ModelInfo = { maxInputTokens: 128000, maxOutputTokens: 16384 }

export function resolveModelInfo(
  modelId: string,
  configOverrides?: Record<string, ModelInfo>,
): ModelInfo {
  if (configOverrides?.[modelId]) return configOverrides[modelId]
  if (WELL_KNOWN_MODELS[modelId]) return WELL_KNOWN_MODELS[modelId]
  return DEFAULT_MODEL_INFO
}
