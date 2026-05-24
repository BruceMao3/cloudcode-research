import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'

const INSTALL_DIR = join(process.env.HOME ?? '', '.local', 'share', 'cloudcode')
const VERSION_FILE = join(INSTALL_DIR, 'version')

function detectPlatform(): string {
  const os = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : ''
  if (!os) {
    throw new Error(`Unsupported OS: ${process.platform}`)
  }

  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : ''
  if (!arch) {
    throw new Error(`Unsupported architecture: ${process.arch}`)
  }

  return `${os}-${arch}`
}

function getInstalledVersion(): string | null {
  try {
    return readFileSync(VERSION_FILE, 'utf-8').trim()
  } catch {
    return null
  }
}

function sha256sum(filePath: string): string {
  // macOS uses shasum, Linux uses sha256sum
  try {
    const output = execFileSync('sha256sum', [filePath], { encoding: 'utf-8' })
    return output.split(/\s+/)[0]
  } catch {
    // Fall back to shasum (macOS)
    const output = execFileSync('shasum', ['-a', '256', filePath], { encoding: 'utf-8' })
    return output.split(/\s+/)[0]
  }
}

interface ManifestFile {
  sha256: string
  size: number
  platform: string
  arch: string
}

interface Manifest {
  version: string
  date: string
  min_version: string
  files: Record<string, ManifestFile>
}

export async function updateCommand(): Promise<void> {
  try {
    await doUpdate()
  } catch (err: any) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}

async function doUpdate(): Promise<void> {
  const baseUrl = process.env.CLOUDCODE_MIRROR ?? 'https://dl.cloudcodes.org'
  const platform = detectPlatform()

  // Fetch manifest
  console.log('Checking for updates...')
  const tmpDir = join(tmpdir(), `cloudcode-update-${randomBytes(4).toString('hex')}`)
  mkdirSync(tmpDir, { recursive: true })

  const manifestPath = join(tmpDir, 'manifest.json')
  try {
    execFileSync('curl', [
      '-fsSL',
      '--connect-timeout', '10',
      `${baseUrl}/latest/manifest.json`,
      '-o', manifestPath,
    ], { stdio: 'pipe' })
  } catch {
    cleanup(tmpDir)
    throw new Error(`Failed to fetch manifest from ${baseUrl}/latest/manifest.json`)
  }

  let manifest: Manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'))
  } catch {
    cleanup(tmpDir)
    throw new Error('Failed to parse manifest.json')
  }

  const remoteVersion = manifest.version
  const installedVersion = getInstalledVersion()

  // Version check
  if (installedVersion === remoteVersion) {
    console.log(`CloudCode ${remoteVersion} is already up to date.`)
    cleanup(tmpDir)
    return
  }

  if (installedVersion) {
    console.log(`Current version: ${installedVersion}`)
  }
  console.log(`New version: ${remoteVersion}`)
  console.log('')

  // Determine tarball name and checksum
  const tarName = `cloudcode-${platform}.tar.gz`
  const fileEntry = manifest.files?.[tarName]
  if (!fileEntry) {
    cleanup(tmpDir)
    throw new Error(`No release available for platform ${platform}`)
  }
  const expectedChecksum = fileEntry.sha256

  // Download tarball
  const tarballUrl = `${baseUrl}/releases/${remoteVersion}/${tarName}`
  const tarballPath = join(tmpDir, 'cloudcode.tar.gz')

  console.log(`Downloading ${tarballUrl}...`)
  try {
    execFileSync('curl', [
      '-fSL',
      '--progress-bar',
      tarballUrl,
      '-o', tarballPath,
    ], { stdio: ['pipe', 'pipe', 'inherit'] })
  } catch {
    cleanup(tmpDir)
    throw new Error(`Failed to download release from ${tarballUrl}`)
  }

  // SHA256 verification
  console.log('Verifying SHA256...')
  const actualChecksum = sha256sum(tarballPath)
  if (actualChecksum !== expectedChecksum) {
    cleanup(tmpDir)
    throw new Error(
      `SHA256 mismatch\n  expected: ${expectedChecksum}\n  actual:   ${actualChecksum}`
    )
  }
  console.log('Checksum OK')
  console.log('')

  // GPG signature verification (optional)
  let gpgAvailable = false
  try {
    execFileSync('which', ['gpg'], { stdio: 'pipe' })
    gpgAvailable = true
  } catch {
    // gpg not installed
  }

  if (gpgAvailable) {
    try {
      execFileSync('gpg', ['--list-keys', 'CloudCode Release'], { stdio: 'pipe' })
    } catch {
      console.log('Importing GPG key...')
      const keyData = execFileSync('curl', [
        '-fsSL',
        `${baseUrl}/keys/cloudcode.asc`,
      ], { encoding: 'utf-8' })
      execFileSync('gpg', ['--import'], { input: keyData, stdio: ['pipe', 'pipe', 'pipe'] })
    }

    console.log('Verifying GPG signature...')
    const ascPath = join(tmpDir, 'manifest.json.asc')
    try {
      execFileSync('curl', [
        '-fsSL',
        `${baseUrl}/releases/${remoteVersion}/manifest.json.asc`,
        '-o', ascPath,
      ], { stdio: 'pipe' })
    } catch {
      console.log('GPG signature not available, skipping')
      return
    }

    try {
      execFileSync('gpg', ['--verify', ascPath, manifestPath], { stdio: 'pipe' })
      console.log('GPG signature verified')
    } catch {
      cleanup(tmpDir)
      throw new Error('GPG signature verification FAILED')
    }
  } else {
    console.log('GPG not installed, signature verification skipped')
  }
  console.log('')

  // Replace installation
  console.log(`Installing to ${INSTALL_DIR}...`)

  // Unlock read-only lib/ from previous install before removing
  try {
    execFileSync('chmod', ['-R', '755', INSTALL_DIR], { stdio: 'pipe' })
  } catch {
    // May not exist yet
  }

  rmSync(INSTALL_DIR, { recursive: true, force: true })
  mkdirSync(INSTALL_DIR, { recursive: true })

  // Extract tarball
  execFileSync('tar', ['-xzf', tarballPath, '-C', INSTALL_DIR], { stdio: 'pipe' })

  // Write version file
  writeFileSync(VERSION_FILE, remoteVersion + '\n')

  // Make binary executable
  const binaryPath = join(INSTALL_DIR, 'bin', 'cloudcode')
  try {
    chmodSync(binaryPath, 0o755)
  } catch {
    // Binary may be at a different location in the tarball
  }

  // Lock lib/ directory
  const libDir = join(INSTALL_DIR, 'lib')
  try {
    execFileSync('chmod', ['-R', '555', libDir], { stdio: 'ignore' })
  } catch {
    // lib/ may not exist
  }

  cleanup(tmpDir)

  console.log(`Updated to v${remoteVersion}.`)
  console.log('Restart any running cloudcode sessions to use the new version.')
}

function cleanup(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Best effort
  }
}
