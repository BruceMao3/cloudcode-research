import axios from 'axios'
import { resolveKey } from '../../utils/resolveKey.js'
import { loadToolsConfig } from '../../services/config/toolsConfig.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'

export interface BraveSearchResult {
  title: string
  url: string
  description: string
}

export interface BraveSearchOutput {
  query: string
  results: BraveSearchResult[]
  durationSeconds: number
  source: string
}

export function formatBraveResults(
  query: string,
  braveResponse: any,
  durationSeconds: number,
): BraveSearchOutput {
  const results: BraveSearchResult[] = (braveResponse?.web?.results ?? []).map((r: any) => ({
    title: r.title ?? '',
    url: r.url ?? '',
    description: r.description ?? '',
  }))
  return { query, results, durationSeconds, source: 'brave' }
}

export function filterResults(
  results: BraveSearchResult[],
  allowedDomains?: string[],
  blockedDomains?: string[],
): BraveSearchResult[] {
  let filtered = results
  if (allowedDomains?.length) {
    filtered = filtered.filter(r => {
      try {
        const host = new URL(r.url).hostname
        return allowedDomains.some(d => host === d || host.endsWith('.' + d))
      } catch {
        return false
      }
    })
  }
  if (blockedDomains?.length) {
    filtered = filtered.filter(r => {
      try {
        const host = new URL(r.url).hostname
        return !blockedDomains.some(d => host === d || host.endsWith('.' + d))
      } catch {
        return true
      }
    })
  }
  return filtered
}

export async function searchBrave(
  query: string,
  options?: { allowedDomains?: string[]; blockedDomains?: string[] },
): Promise<BraveSearchOutput> {
  const configDir = getClaudeConfigHomeDir()
  const config = loadToolsConfig(configDir)
  const maxResults = config.webSearch.maxResults
  const apiKey = resolveKey(config.webSearch.apiKey, 'BRAVE_SEARCH_API_KEY')

  if (!apiKey) {
    throw new Error(
      'Brave Search API key not configured. Set apiKey in ~/.cloudcode/config.json tools.webSearch or set BRAVE_SEARCH_API_KEY env var. Get a free key at https://brave.com/search/api/',
    )
  }

  const start = performance.now()
  try {
    const response = await axios.get('https://api.search.brave.com/res/v1/web/search', {
      params: { q: query, count: maxResults },
      headers: {
        'X-Subscription-Token': apiKey,
        'Accept': 'application/json',
      },
      timeout: 10000,
    })

    const durationSeconds = (performance.now() - start) / 1000
    const formatted = formatBraveResults(query, response.data, durationSeconds)
    formatted.results = filterResults(formatted.results, options?.allowedDomains, options?.blockedDomains)
    return formatted
  } catch (err: any) {
    if (err.response?.status === 429) {
      throw new Error('Brave Search rate limit reached (free tier: 1 req/sec, 2000/month). Try again later.')
    }
    throw new Error(`Brave Search unavailable: ${err.message}`)
  }
}
