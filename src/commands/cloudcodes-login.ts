import { loginToAuth, saveCredentials } from '../utils/auth-client.js'

function readLine(prompt: string): Promise<string> {
  return new Promise(resolve => {
    process.stderr.write(prompt)
    let buf = ''
    const onData = (chunk: Buffer) => {
      const ch = chunk.toString()
      for (const c of ch) {
        if (c === '\n' || c === '\r') {
          process.stdin.removeListener('data', onData)
          process.stdin.setRawMode?.(false)
          process.stdin.pause()
          process.stderr.write('\n')
          resolve(buf)
          return
        } else if (c === '\u0003') { // Ctrl+C
          process.stdin.removeListener('data', onData)
          process.stdin.setRawMode?.(false)
          process.stderr.write('\n')
          process.exit(0)
        } else if (c === '\u007f' || c === '\b') { // Backspace
          if (buf.length > 0) {
            buf = buf.slice(0, -1)
            // Erase character on screen
            process.stderr.write('\b \b')
          }
        } else if (c.charCodeAt(0) >= 32) {
          buf += c
          process.stderr.write(c) // echo for username
        }
      }
    }
    process.stdin.setRawMode?.(true)
    process.stdin.resume()
    process.stdin.on('data', onData)
  })
}

function readPassword(prompt: string): Promise<string> {
  return new Promise(resolve => {
    process.stderr.write(prompt)
    let buf = ''
    const onData = (chunk: Buffer) => {
      const ch = chunk.toString()
      for (const c of ch) {
        if (c === '\n' || c === '\r') {
          process.stdin.removeListener('data', onData)
          process.stdin.setRawMode?.(false)
          process.stdin.pause()
          process.stderr.write('\n')
          resolve(buf)
          return
        } else if (c === '\u0003') { // Ctrl+C
          process.stdin.removeListener('data', onData)
          process.stdin.setRawMode?.(false)
          process.stderr.write('\n')
          process.exit(0)
        } else if (c === '\u007f' || c === '\b') { // Backspace
          buf = buf.slice(0, -1)
          // No visual feedback for password
        } else if (c.charCodeAt(0) >= 32) {
          buf += c
          // No echo — password is hidden
        }
      }
    }
    process.stdin.setRawMode?.(true)
    process.stdin.resume()
    process.stdin.on('data', onData)
  })
}

export async function loginCommand(options?: { server?: string }): Promise<void> {
  try {
    const username = await readLine('  Username: ')
    const password = await readPassword('  Password: ')

    if (!username || !password) {
      console.error('Username and password are required')
      process.exit(1)
    }

    const creds = await loginToAuth(username, password, options?.server)
    saveCredentials(creds)

    const expiryDate = new Date(creds.account_expires).toLocaleDateString()
    console.log('')
    console.log('  Logged in')
    console.log(`  Account valid until: ${expiryDate}`)
  } catch (err: any) {
    if (err.response?.data?.error) {
      console.error(`\n  Error: ${err.response.data.error}`)
    } else {
      console.error(`\n  Error: ${err.message}`)
    }
    process.exit(1)
  }
}
