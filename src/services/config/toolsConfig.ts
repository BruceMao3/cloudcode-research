import { readFileSync, existsSync } from 'fs'
import { join } from 'path'

export interface WebFetchConfig {
  enabled: boolean
  extractionModel: string
}

export interface WebSearchConfig {
  enabled: boolean
  provider: string
  apiKey?: string
  maxResults: number
}

export interface ToolsConfig {
  webFetch: WebFetchConfig
  webSearch: WebSearchConfig
}

const DEFAULTS: ToolsConfig = {
  webFetch: { enabled: true, extractionModel: 'gpt-4.1-nano' },
  webSearch: { enabled: true, provider: 'brave', maxResults: 5 },
}

export function loadToolsConfig(configDir: string): ToolsConfig {
  const configPath = join(configDir, 'config.json')
  if (!existsSync(configPath)) return structuredClone(DEFAULTS)
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf-8'))
    const tools = raw.tools || {}
    return {
      webFetch: {
        enabled: tools.webFetch?.enabled ?? DEFAULTS.webFetch.enabled,
        extractionModel: tools.webFetch?.extractionModel ?? DEFAULTS.webFetch.extractionModel,
      },
      webSearch: {
        enabled: tools.webSearch?.enabled ?? DEFAULTS.webSearch.enabled,
        provider: tools.webSearch?.provider ?? DEFAULTS.webSearch.provider,
        apiKey: tools.webSearch?.apiKey,
        maxResults: Math.min(tools.webSearch?.maxResults ?? DEFAULTS.webSearch.maxResults, 10),
      },
    }
  } catch {
    return structuredClone(DEFAULTS)
  }
}
