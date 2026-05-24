import { deleteCredentials, loadCredentials } from '../utils/auth-client.js'

export function logoutCommand(): void {
  const creds = loadCredentials()
  if (!creds) {
    console.log('  Not logged in.')
    return
  }
  deleteCredentials()
  console.log('  Logged out (credentials removed)')
}
