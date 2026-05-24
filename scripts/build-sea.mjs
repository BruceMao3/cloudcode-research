#!/usr/bin/env node
/**
 * SEA (Single Executable Application) build script for CloudCode.
 *
 * Orchestrates the full pipeline:
 *   1. Download & cache an official Node.js binary
 *   2. Bundle cli.mjs via esbuild
 *   3. Generate the SEA blob
 *   4. Inject the blob into the Node binary with postject
 *   5. Collect native addons (sharp, turndown, fsevents)
 *   6. Codesign on macOS
 *   7. Package as tar.gz with manifest
 *
 * Usage:
 *   node scripts/build-sea.mjs [--platform darwin|linux] [--arch arm64|x64] [--notarize]
 */

import { execFileSync, execSync } from 'node:child_process'
import {
  mkdirSync,
  rmSync,
  cpSync,
  copyFileSync,
  writeFileSync,
  existsSync,
  readFileSync,
  chmodSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { platform as osPlatform, arch as osArch } from 'node:os'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NODE_VERSION = '22.22.0'
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE_DIR = join(PROJECT_ROOT, '.cache')

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs() {
  const args = process.argv.slice(2)
  let platform = osPlatform()
  let arch = osArch()
  const notarize = args.includes('--notarize')

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--platform' && args[i + 1]) {
      platform = args[++i]
    } else if (args[i] === '--arch' && args[i + 1]) {
      arch = args[++i]
    }
  }
  return { platform, arch, notarize }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sha256(filePath) {
  const data = readFileSync(filePath)
  return createHash('sha256').update(data).digest('hex')
}

/** Use execFileSync (no shell) — safe for all arguments */
function runFile(file, args = [], opts = {}) {
  console.log(`  $ ${file} ${args.join(' ')}`)
  execFileSync(file, args, { stdio: 'inherit', cwd: PROJECT_ROOT, ...opts })
}

function fileSize(filePath) {
  const bytes = statSync(filePath).size
  const mb = (bytes / 1024 / 1024).toFixed(1)
  return `${mb} MB`
}

// ---------------------------------------------------------------------------
// Step 1: Download Node.js binary
// ---------------------------------------------------------------------------

function downloadNode(platform, arch) {
  console.log('\n--- Step 1: Download Node.js binary ---')

  const ext = platform === 'win32' ? 'zip' : 'tar.gz'
  const nodePlatform = platform === 'win32' ? 'win' : platform
  const archiveName = `node-v${NODE_VERSION}-${nodePlatform}-${arch}`
  const archiveFile = `${archiveName}.${ext}`
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${archiveFile}`

  mkdirSync(CACHE_DIR, { recursive: true })

  const cachedArchive = join(CACHE_DIR, archiveFile)
  const binaryName = platform === 'win32' ? 'node.exe' : 'node'
  const cachedBinary = join(CACHE_DIR, `node-${NODE_VERSION}-${nodePlatform}-${arch}`)

  if (existsSync(cachedBinary)) {
    console.log(`  Using cached binary: ${cachedBinary}`)
    return cachedBinary
  }

  if (!existsSync(cachedArchive)) {
    console.log(`  Downloading ${url} ...`)
    runFile('curl', ['-fSL', '-o', cachedArchive, url])
  }

  // Extract just the node binary
  console.log('  Extracting node binary ...')
  if (platform === 'win32') {
    throw new Error('Windows builds not yet supported')
  } else {
    runFile('tar', [
      '-xzf', cachedArchive,
      '-C', CACHE_DIR,
      `${archiveName}/bin/${binaryName}`,
    ])
    const extracted = join(CACHE_DIR, archiveName, 'bin', binaryName)
    copyFileSync(extracted, cachedBinary)
    chmodSync(cachedBinary, 0o755)
    // Clean up extracted directory
    rmSync(join(CACHE_DIR, archiveName), { recursive: true, force: true })
  }

  console.log(`  Cached binary: ${cachedBinary}`)
  return cachedBinary
}

// ---------------------------------------------------------------------------
// Step 2: Verify SEA fuse
// ---------------------------------------------------------------------------

function verifyFuse(binaryPath) {
  console.log('\n--- Step 2: Verify SEA fuse ---')
  const data = readFileSync(binaryPath)
  const fuseIdx = data.indexOf(SEA_FUSE)
  if (fuseIdx === -1) {
    throw new Error(`SEA fuse not found in ${binaryPath}. This Node binary may not support SEA.`)
  }
  console.log(`  SEA fuse found at offset ${fuseIdx}`)
}

// ---------------------------------------------------------------------------
// Step 3: Bundle cli.mjs (CJS for SEA)
// ---------------------------------------------------------------------------

function buildBundle() {
  console.log('\n--- Step 3: Bundle cli.mjs via esbuild (CJS for SEA) ---')

  // Node.js SEA executes embedded code as CommonJS. The standard build.mjs
  // outputs ESM (format: 'esm'), which fails in the SEA embedding context.
  // We invoke build.mjs with an env flag so it can switch to CJS output.
  runFile('node', ['build.mjs'], { env: { ...process.env, SEA_BUILD: '1' } })
}

// ---------------------------------------------------------------------------
// Step 4: Generate SEA blob
// ---------------------------------------------------------------------------

function generateBlob() {
  console.log('\n--- Step 4: Generate SEA blob ---')
  runFile('node', ['--experimental-sea-config', 'sea-config.json'])
}

// ---------------------------------------------------------------------------
// Step 5: Inject blob into Node binary
// ---------------------------------------------------------------------------

function injectBlob(nodeBinaryPath, platform, distBinDir) {
  console.log('\n--- Step 5: Copy Node binary & inject blob ---')

  const binaryName = platform === 'win32' ? 'cloudcode.exe' : 'cloudcode'
  const targetBinary = join(distBinDir, binaryName)

  mkdirSync(distBinDir, { recursive: true })
  copyFileSync(nodeBinaryPath, targetBinary)
  chmodSync(targetBinary, 0o755)

  // On macOS we must remove the existing signature before injecting
  if (platform === 'darwin') {
    console.log('  Removing existing codesign ...')
    runFile('codesign', ['--remove-signature', targetBinary])
  }

  const blobPath = join(PROJECT_ROOT, 'sea-prep.blob')

  const postjectArgs = [
    'postject',
    targetBinary,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse', SEA_FUSE,
  ]
  if (platform === 'darwin') {
    postjectArgs.push('--macho-segment-name', 'NODE_SEA')
  }

  console.log(`  $ npx ${postjectArgs.join(' ')}`)
  runFile('npx', postjectArgs)

  return targetBinary
}

// ---------------------------------------------------------------------------
// Step 6: Collect native addons
// ---------------------------------------------------------------------------

function collectExternals(platform, distDir) {
  console.log('\n--- Step 6: Collect native addons ---')

  const externalsDir = join(CACHE_DIR, 'sea-externals')
  rmSync(externalsDir, { recursive: true, force: true })
  mkdirSync(externalsDir, { recursive: true })

  // Write a minimal package.json
  writeFileSync(join(externalsDir, 'package.json'), JSON.stringify({
    name: 'sea-externals',
    private: true,
    version: '0.0.0',
  }))

  // Install npm packages (sharp, turndown)
  const packages = ['sharp', 'turndown']
  console.log(`  Installing: ${packages.join(', ')}`)
  runFile('npm', ['install', '--omit=dev', ...packages], { cwd: externalsDir })

  // Copy node_modules to dist/lib/
  const libDir = join(distDir, 'lib', 'node_modules')
  mkdirSync(libDir, { recursive: true })

  cpSync(join(externalsDir, 'node_modules'), libDir, { recursive: true })

  // fsevents on macOS: copy from project node_modules (prebuilt binary)
  if (platform === 'darwin') {
    const projectFsevents = join(PROJECT_ROOT, 'node_modules', 'fsevents')
    if (existsSync(projectFsevents)) {
      console.log('  Copying fsevents from project node_modules ...')
      cpSync(projectFsevents, join(libDir, 'fsevents'), { recursive: true })
    } else {
      console.warn('  Warning: fsevents not found in project node_modules, skipping')
    }
  }

  // Create _sea.js placeholder
  writeFileSync(join(libDir, '_sea.js'), '// SEA external module anchor\n')

  console.log(`  Externals installed to ${libDir}`)
}

// ---------------------------------------------------------------------------
// Step 7: Codesign (macOS) + optional notarization
// ---------------------------------------------------------------------------

function codesign(binaryPath, platform, notarize) {
  if (platform !== 'darwin') return
  console.log('\n--- Step 7: Signing binary ---')
  runFile('codesign', ['--remove-signature', binaryPath])

  if (notarize) {
    const identity = process.env.CODESIGN_IDENTITY || 'Developer ID Application: WENBO MAO (K4BFHQNSCL)'
    const entitlements = join(PROJECT_ROOT, 'scripts', 'entitlements.plist')
    console.log(`  Signing with: ${identity}`)
    console.log(`  Entitlements: ${entitlements}`)
    execFileSync('codesign', ['--sign', identity, '--options', 'runtime', '--timestamp', '--entitlements', entitlements, binaryPath], { stdio: 'inherit' })

    console.log('  Notarizing (this takes 1-5 minutes)...')
    const zipPath = binaryPath + '.zip'
    execSync(`ditto -c -k --keepParent "${binaryPath}" "${zipPath}"`, { stdio: 'inherit' })
    execSync(`xcrun notarytool submit "${zipPath}" --keychain-profile "cloudcode-profile" --wait`, { stdio: 'inherit' })
    // stapler staple doesn't work on bare binaries (only .app/.pkg/.dmg).
    // Skip — macOS checks notarization online via OCSP on first run.
    try {
      execFileSync('xcrun', ['stapler', 'staple', binaryPath], { stdio: 'inherit' })
    } catch {
      console.log('  Note: stapler skipped (normal for CLI binaries — online notarization check still works)')
    }
    unlinkSync(zipPath)
    console.log('  ✓ Notarization complete')
  } else {
    runFile('codesign', ['--sign', '-', binaryPath])
  }
}

// ---------------------------------------------------------------------------
// Step 8: Version file
// ---------------------------------------------------------------------------

function writeVersion(distDir) {
  console.log('\n--- Step 8: Write version file ---')
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8'))
  const versionInfo = {
    version: pkg.version,
    nodeVersion: NODE_VERSION,
    builtAt: new Date().toISOString(),
  }
  writeFileSync(join(distDir, 'version.json'), JSON.stringify(versionInfo, null, 2) + '\n')
  console.log(`  Version: ${pkg.version}`)
}

// ---------------------------------------------------------------------------
// Step 9: Package as tar.gz
// ---------------------------------------------------------------------------

function packageTarball(platform, arch, distDir) {
  console.log('\n--- Step 9: Package as tar.gz ---')

  const tarName = `cloudcode-${platform}-${arch}.tar.gz`
  const tarPath = join(distDir, tarName)

  // Use execFileSync with tar — no shell needed
  runFile('tar', ['-czf', tarPath, '-C', distDir, 'bin', 'lib', 'version.json'])

  console.log(`  Created: ${tarPath} (${fileSize(tarPath)})`)
  return tarPath
}

// ---------------------------------------------------------------------------
// Step 10: Generate manifest
// ---------------------------------------------------------------------------

function generateManifest(platform, arch, distDir, tarPath, binaryPath) {
  console.log('\n--- Step 10: Generate manifest ---')

  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8'))
  const tarName = `cloudcode-${platform}-${arch}.tar.gz`
  const tarData = readFileSync(tarPath)

  const manifest = {
    version: pkg.version,
    date: new Date().toISOString().split('T')[0],
    min_version: pkg.version,
    files: {
      [tarName]: {
        sha256: createHash('sha256').update(tarData).digest('hex'),
        size: tarData.length,
        platform,
        arch,
      },
    },
  }

  const manifestJson = JSON.stringify(manifest, null, 2) + '\n'

  // Write into the platform-specific dist dir (for per-platform inspection)
  const manifestPath = join(distDir, 'manifest.json')
  writeFileSync(manifestPath, manifestJson)
  console.log(`  Manifest written to ${manifestPath}`)

  // Also write to dist/manifest.json so release.sh can find it without
  // knowing the platform/arch subdirectory name.
  const rootManifestPath = join(PROJECT_ROOT, 'dist', 'manifest.json')
  writeFileSync(rootManifestPath, manifestJson)
  console.log(`  Manifest also written to ${rootManifestPath}`)

  return manifest
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const { platform, arch, notarize } = parseArgs()
  console.log(`\nBuilding SEA for ${platform}-${arch}`)
  if (notarize) console.log('Notarization: ENABLED')
  console.log(`Node.js version: ${NODE_VERSION}`)
  console.log(`Project root: ${PROJECT_ROOT}`)

  const distDir = join(PROJECT_ROOT, 'dist', `${platform}-${arch}`)
  const distBinDir = join(distDir, 'bin')

  // Clean previous build
  rmSync(distDir, { recursive: true, force: true })

  // Execute pipeline
  const nodeBinary = downloadNode(platform, arch)
  verifyFuse(nodeBinary)
  buildBundle()
  generateBlob()
  const binaryPath = injectBlob(nodeBinary, platform, distBinDir)
  codesign(binaryPath, platform, notarize)
  collectExternals(platform, distDir)
  writeVersion(distDir)
  const tarPath = packageTarball(platform, arch, distDir)
  const manifest = generateManifest(platform, arch, distDir, tarPath, binaryPath)

  // Summary
  const tarName = `cloudcode-${platform}-${arch}.tar.gz`
  console.log('\n=== Build Complete ===')
  console.log(`  Binary:  ${binaryPath} (${fileSize(binaryPath)})`)
  console.log(`  Tarball: ${tarPath} (${fileSize(tarPath)})`)
  console.log(`  Version: ${manifest.version}`)
  console.log(`  SHA256:  ${manifest.files[tarName].sha256}`)
}

main().catch((err) => {
  console.error('\nBuild failed:', err.message)
  process.exit(1)
})
