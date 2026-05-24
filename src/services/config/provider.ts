// src/services/config/provider.ts
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'fs'
import { join } from 'path'
import { env } from '../../utils/env.js'
import type { ModelInfo } from './wellKnownModels.js'

export type { ModelInfo } from './wellKnownModels.js'
export { resolveModelInfo } from './wellKnownModels.js'

export interface ProviderEntry {
  name: string
  baseURL: string
  apiKey: string
  model: string
  models?: Record<string, ModelInfo>
}

export interface ProviderConfig {
  activeProvider: string
  providers: Record<string, ProviderEntry>
}

export interface ResolvedCredentials {
  type: 'anthropic' | 'openai'
  apiKey: string
  baseURL: string
  model: string
}

const DEFAULT_CONFIG: ProviderConfig = {
  activeProvider: 'anthropic',
  providers: {
    anthropic: {
      name: 'Anthropic',
      baseURL: 'https://api.anthropic.com',
      apiKey: '',
      model: 'claude-sonnet-4-6',
    },
  },
}

export function loadProviderConfig(configDir: string): ProviderConfig {
  const configPath = join(configDir, 'config.json')
  if (!existsSync(configPath)) return structuredClone(DEFAULT_CONFIG)
  try {
    return JSON.parse(readFileSync(configPath, 'utf-8')) as ProviderConfig
  } catch {
    return structuredClone(DEFAULT_CONFIG)
  }
}

export function saveProviderConfig(configDir: string, config: ProviderConfig): void {
  mkdirSync(configDir, { recursive: true })
  const configPath = join(configDir, 'config.json')
  const tmpPath = configPath + '.tmp'
  writeFileSync(tmpPath, JSON.stringify(config, null, 2))
  renameSync(tmpPath, configPath)
}

export function resolveActiveProvider(config: ProviderConfig, cliFlag?: string): string {
  return env('PROVIDER') ?? cliFlag ?? config.activeProvider ?? 'anthropic'
}

export function resolveCredentials(providerKey: string, config: ProviderConfig): ResolvedCredentials {
  const entry = config.providers[providerKey]
  return {
    type: providerKey === 'anthropic' ? 'anthropic' : 'openai',
    apiKey: env('API_KEY') ?? entry?.apiKey ?? '',
    baseURL: env('BASE_URL') ?? entry?.baseURL ?? '',
    model: env('MODEL') ?? entry?.model ?? '',
  }
}
