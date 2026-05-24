import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { gt } from './semver.js'

const BASE_URL = process.env.CLOUDCODE_MIRROR ?? 'https://dl.cloudcodes.org'
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000 // 24 hours
const VERSION_FILE = join(homedir(), '.local', 'share', 'cloudcode', 'version')

interface UpdateCheckState {
  lastCheck: number
  latestVersion: string
}

function readState(statePath: string): UpdateCheckState | null {
  try {
    return JSON.parse(readFileSync(statePath, 'utf-8')) as UpdateCheckState
  } catch {
    return null
  }
}

function readInstalledVersion(): string | null {
  try {
    return readFileSync(VERSION_FILE, 'utf-8').trim()
  } catch {
    return null
  }
}

function showNotice(latestVersion: string): void {
  process.stderr.write(`\n  CloudCode ${latestVersion} available. Run: cloudcode update\n\n`)
}

/**
 * Fire-and-forget background update check.
 * Never throws, never blocks, never awaits.
 */
export function checkForUpdateInBackground(): void {
  try {
    const configDir = getClaudeConfigHomeDir()
    const statePath = join(configDir, 'update-check.json')
    const state = readState(statePath)
    const installedVersion = readInstalledVersion()

    // If we have a cached latest version and an installed version, show notice
    let alreadyNotified = false
    if (state?.latestVersion && installedVersion) {
      try {
        if (gt(state.latestVersion, installedVersion)) {
          showNotice(state.latestVersion)
          alreadyNotified = true
        }
      } catch {
        // semver parse failure — ignore
      }
    }

    // If less than 24 hours since last check, we're done
    if (state?.lastCheck && Date.now() - state.lastCheck < CHECK_INTERVAL_MS) {
      return
    }

    // Background fetch — fire and forget
    fetch(`${BASE_URL}/latest/manifest.json`, {
      signal: AbortSignal.timeout(3000),
    })
      .then((res) => {
        if (!res.ok) return
        return res.json()
      })
      .then((manifest: any) => {
        if (!manifest?.version) return

        const latestVersion = manifest.version as string
        const newState: UpdateCheckState = {
          lastCheck: Date.now(),
          latestVersion,
        }

        try {
          mkdirSync(configDir, { recursive: true })
          writeFileSync(statePath, JSON.stringify(newState, null, 2))
        } catch {
          // Can't write state — not critical
        }

        // Show notice from fresh fetch only if we didn't already show from cache
        if (!alreadyNotified && installedVersion) {
          try {
            if (gt(latestVersion, installedVersion)) {
              showNotice(latestVersion)
            }
          } catch {
            // semver parse failure — ignore
          }
        }
      })
      .catch(() => {
        // Network failure — silently return, do NOT update lastCheck
      })
  } catch {
    // Top-level catch — never throw from fire-and-forget
  }
}
