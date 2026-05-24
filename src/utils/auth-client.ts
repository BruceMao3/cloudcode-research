import { readFileSync, writeFileSync, unlinkSync, chmodSync, statSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { existsSync } from 'fs'
import axios from 'axios'
import { getClaudeConfigHomeDir } from './envUtils.js'

const DEFAULT_AUTH_SERVER = 'https://auth.cloudcodes.org'
const AUTH_SERVER_ENV_KEY = 'CLOUDCODE_AUTH_SERVER'
const RENEW_URL = 'https://cloudcodes.org/renew'

export interface Credentials {
  access_token: string
  refresh_token: string
  expires_at: string
  account_expires: string
  auth_server: string
}

function getCredentialsPath(): string {
  return join(getClaudeConfigHomeDir(), 'credentials.json')
}

function getAuthServer(): string {
  return process.env[AUTH_SERVER_ENV_KEY] || DEFAULT_AUTH_SERVER
}

export function loadCredentials(): Credentials | null {
  const path = getCredentialsPath()
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return null
  }
}

export function saveCredentials(creds: Credentials): void {
  const path = getCredentialsPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(creds, null, 2))
  chmodSync(path, 0o600)
}

export function deleteCredentials(): void {
  const path = getCredentialsPath()
  if (existsSync(path)) unlinkSync(path)
}

export function checkCredentialsPermissions(): 'ok' | 'insecure' | 'missing' {
  const path = getCredentialsPath()
  if (!existsSync(path)) return 'missing'
  try {
    const stat = statSync(path)
    const mode = stat.mode & 0o777
    return mode === 0o600 ? 'ok' : 'insecure'
  } catch {
    return 'missing'
  }
}

export async function loginToAuth(username: string, password: string, server?: string): Promise<Credentials> {
  const authServer = server || getAuthServer()
  const response = await axios.post(`${authServer}/api/login`, { username, password }, { timeout: 10000 })
  return {
    access_token: response.data.access_token,
    refresh_token: response.data.refresh_token,
    expires_at: response.data.expires_at,
    account_expires: response.data.account_expires,
    auth_server: authServer,
  }
}

export async function refreshAuth(creds: Credentials): Promise<Credentials> {
  const response = await axios.post(`${creds.auth_server}/api/refresh`, {
    refresh_token: creds.refresh_token,
  }, { timeout: 10000 })
  return {
    ...creds,
    access_token: response.data.access_token,
    expires_at: response.data.expires_at,
  }
}

export function isTokenExpired(expiresAt: string): boolean {
  return new Date(expiresAt) < new Date()
}

export function isAccountExpired(accountExpires: string): boolean {
  return new Date(accountExpires) < new Date()
}

export function isAccountExpiringSoon(accountExpires: string, daysThreshold: number = 7): boolean {
  const expiryDate = new Date(accountExpires)
  const warningDate = new Date(Date.now() + daysThreshold * 24 * 60 * 60 * 1000)
  return expiryDate < warningDate && expiryDate > new Date()
}

export function getRenewUrl(): string {
  return RENEW_URL
}
