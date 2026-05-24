import { saveCredentials } from '../utils/auth-client.js'

const DEFAULT_AUTH_SERVER = 'https://auth.cloudcodes.org'

export async function activateCommand(code: string, options?: { server?: string }): Promise<void> {
  const authServer = options?.server || process.env.CLOUDCODE_AUTH_SERVER || DEFAULT_AUTH_SERVER

  console.log('Activating...')

  try {
    const response = await fetch(`${authServer}/api/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activation_code: code }),
      signal: AbortSignal.timeout(10000),
    })

    const data = await response.json() as any

    if (!response.ok) {
      console.error(`  Error: ${data.error || 'Activation failed'}`)
      process.exit(1)
    }

    saveCredentials({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at,
      account_expires: data.account_expires,
      auth_server: authServer,
    })

    const expiryDate = new Date(data.account_expires).toLocaleDateString()
    console.log('  Activated')
    console.log(`  Account valid until: ${expiryDate}`)
  } catch (err: any) {
    console.error(`  Error: ${err.message}`)
    process.exit(1)
  }
}
