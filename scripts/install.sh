#!/usr/bin/env bash
set -euo pipefail

# CloudCode installer
# Usage: curl -fsSL https://dl.cloudcodes.org/install.sh | bash
#        bash install.sh [--force]

INSTALL_DIR="${HOME}/.local/share/cloudcode"
BIN_DIR="${HOME}/.local/bin"

# Offline detection: if script directory contains CDN mirror structure, use local files
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "${SCRIPT_DIR}/latest" ] && [ -d "${SCRIPT_DIR}/releases" ]; then
  BASE_URL="file://${SCRIPT_DIR}"
else
  BASE_URL="${CLOUDCODE_MIRROR:-https://dl.cloudcodes.org}"
fi

MANIFEST_URL="${BASE_URL}/latest/manifest.json"

FORCE=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
  esac
done

# ── OS / arch detection ────────────────────────────────────────────────────────

detect_platform() {
  local os arch

  case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux)  os="linux"  ;;
    *)
      echo "Unsupported OS: $(uname -s)" >&2
      exit 1
      ;;
  esac

  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64)  arch="x64"   ;;
    *)
      echo "Unsupported architecture: $(uname -m)" >&2
      exit 1
      ;;
  esac

  echo "${os}-${arch}"
}

# ── SHA256 tool detection ──────────────────────────────────────────────────────

detect_sha256() {
  if command -v sha256sum &>/dev/null; then
    echo "sha256sum"
  elif command -v shasum &>/dev/null; then
    echo "shasum -a 256"
  else
    echo "No SHA256 tool found (sha256sum or shasum required)" >&2
    exit 1
  fi
}

verify_sha256() {
  local file="$1"
  local expected="$2"
  local sha_cmd="$3"

  local actual
  actual=$(${sha_cmd} "$file" | awk '{print $1}')

  if [ "$actual" != "$expected" ]; then
    echo "SHA256 mismatch for $file" >&2
    echo "  expected: $expected" >&2
    echo "  actual:   $actual" >&2
    return 1
  fi
}

# ── Main ───────────────────────────────────────────────────────────────────────

PLATFORM=$(detect_platform)

OS="${PLATFORM%%-*}"
ARCH="${PLATFORM##*-}"

case "${OS}-${ARCH}" in
  darwin-arm64|linux-x64)
    ;; # supported
  darwin-x64|linux-arm64)
    echo "Error: ${OS}-${ARCH} is not available yet."
    echo "Currently supported: darwin-arm64, linux-x64"
    exit 1
    ;;
  *)
    echo "Error: unsupported platform ${OS}-${ARCH}"
    exit 1
    ;;
esac

SHA_CMD=$(detect_sha256)

echo "CloudCode installer"
echo "Platform : ${PLATFORM}"
echo "Base URL : ${BASE_URL}"
echo ""

# Download manifest
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Fetching manifest..."
curl -fsSL "${MANIFEST_URL}" -o "${TMP_DIR}/manifest.json"

# Parse fields from manifest
# Manifest format:
# {
#   "version": "1.0.0",
#   "date": "2026-04-03",
#   "min_version": "1.0.0",
#   "files": {
#     "cloudcode-darwin-arm64.tar.gz": {
#       "sha256": "...",
#       "size": 12345,
#       "platform": "darwin",
#       "arch": "arm64"
#     }
#   }
# }

VERSION=$(grep -o '"version"\s*:\s*"[^"]*"' "${TMP_DIR}/manifest.json" | head -1 | grep -o '"[^"]*"$' | tr -d '"')

# Derive tarball filename from platform string (e.g. darwin-arm64 -> cloudcode-darwin-arm64.tar.gz)
TAR_NAME="cloudcode-${PLATFORM}.tar.gz"

# Extract the sha256 from the file entry matching our tarball name.
# Use python3 if available for reliable JSON parsing; fall back to grep.
if command -v python3 &>/dev/null; then
  CHECKSUM=$(python3 -c "
import json, sys
m = json.load(open('${TMP_DIR}/manifest.json'))
entry = m.get('files', {}).get('${TAR_NAME}', {})
print(entry.get('sha256', ''))
")
else
  # Fragile grep fallback: find the block for our tarball filename and grab sha256
  CHECKSUM=$(python3 -c "" 2>/dev/null || \
    grep -A5 "\"${TAR_NAME}\"" "${TMP_DIR}/manifest.json" | \
    grep -o '"sha256"\s*:\s*"[^"]*"' | grep -o '"[^"]*"$' | tr -d '"' | head -1)
fi

if [ -z "$VERSION" ] || [ -z "$CHECKSUM" ]; then
  echo "Could not parse manifest for platform ${PLATFORM}" >&2
  echo "Manifest contents:" >&2
  cat "${TMP_DIR}/manifest.json" >&2
  exit 1
fi

echo "Version  : ${VERSION}"
echo ""

# ── Version check ──────────────────────────────────────────────────────────────

INSTALLED_VERSION=""
if [ -f "${INSTALL_DIR}/version" ]; then
  INSTALLED_VERSION=$(cat "${INSTALL_DIR}/version")
fi

if [ "${FORCE}" -eq 0 ] && [ "${INSTALLED_VERSION}" = "${VERSION}" ]; then
  echo "CloudCode ${VERSION} is already installed. Use --force to reinstall."
  exit 0
fi

# ── Download tarball ───────────────────────────────────────────────────────────

# Tarballs live at: ${BASE_URL}/releases/${VERSION}/${TAR_NAME}
TARBALL_URL="${BASE_URL}/releases/${VERSION}/${TAR_NAME}"
TARBALL_FILE="${TMP_DIR}/cloudcode.tar.gz"

echo "Downloading ${TARBALL_URL}..."
curl -fSL --progress-bar "${TARBALL_URL}" -o "${TARBALL_FILE}"

# ── SHA256 verification ────────────────────────────────────────────────────────

echo "Verifying SHA256..."
verify_sha256 "${TARBALL_FILE}" "${CHECKSUM}" "${SHA_CMD}"
echo "Checksum OK"
echo ""

# GPG signature verification (optional — requires gnupg)
if command -v gpg >/dev/null 2>&1; then
  if ! gpg --list-keys "CloudCode Release" >/dev/null 2>&1; then
    echo "  Importing GPG key..."
    curl -fsSL "${BASE_URL}/keys/cloudcode.asc" | gpg --import 2>/dev/null
  fi
  echo "  Verifying GPG signature..."
  curl -fsSL "${BASE_URL}/releases/${VERSION}/manifest.json.asc" -o "${TMP_DIR}/manifest.json.asc"
  if gpg --verify "${TMP_DIR}/manifest.json.asc" "${TMP_DIR}/manifest.json" 2>/dev/null; then
    echo "  GPG signature verified"
  else
    echo "  GPG signature verification FAILED" >&2
    exit 1
  fi
else
  echo "  GPG not installed, signature verification skipped"
fi
echo ""

# ── Extract ────────────────────────────────────────────────────────────────────

echo "Installing to ${INSTALL_DIR}..."
# Unlock read-only lib/ from previous install before removing
chmod -R 755 "${INSTALL_DIR}" 2>/dev/null || true
rm -rf "${INSTALL_DIR}"
mkdir -p "${INSTALL_DIR}"

# The tarball contains bin/, lib/, version.json at its root (no wrapping directory).
tar -xzf "${TARBALL_FILE}" -C "${INSTALL_DIR}"

# Record installed version
echo "${VERSION}" > "${INSTALL_DIR}/version"

# ── Create _sea.js placeholder ────────────────────────────────────────────────

if [ ! -f "${INSTALL_DIR}/_sea.js" ]; then
  cat > "${INSTALL_DIR}/_sea.js" <<'PLACEHOLDER'
// SEA placeholder — replaced at build time by the injected blob
PLACEHOLDER
fi

# ── Lock lib/ directory ────────────────────────────────────────────────────────

if [ -d "${INSTALL_DIR}/lib" ]; then
  chmod 555 "${INSTALL_DIR}/lib"
fi

# ── Atomic symlink ─────────────────────────────────────────────────────────────

mkdir -p "${BIN_DIR}"
BINARY="${INSTALL_DIR}/bin/cloudcode"

if [ ! -f "${BINARY}" ]; then
  # Fallback: look for any executable named cloudcode inside install dir
  BINARY=$(find "${INSTALL_DIR}" -maxdepth 2 -name "cloudcode" -type f | head -1)
fi

if [ -z "${BINARY}" ]; then
  echo "Could not find cloudcode binary in ${INSTALL_DIR}" >&2
  exit 1
fi

chmod +x "${BINARY}"

# Create wrapper script (not symlink) to set NODE_EXTRA_CA_CERTS for HTTPS
SYMLINK="${BIN_DIR}/cloudcode"
TMP_LINK="${BIN_DIR}/.cloudcode.tmp.$$"
cat > "${TMP_LINK}" << WRAPPER
#!/bin/bash
# CloudCode launcher — sets CA certs for SEA binary HTTPS
CA_CERT=""
[ -f /etc/ssl/cert.pem ] && CA_CERT="/etc/ssl/cert.pem"
[ -f /etc/ssl/certs/ca-certificates.crt ] && CA_CERT="/etc/ssl/certs/ca-certificates.crt"
[ -f /etc/pki/tls/certs/ca-bundle.crt ] && CA_CERT="/etc/pki/tls/certs/ca-bundle.crt"
if [ -n "\$CA_CERT" ] && [ -z "\$NODE_EXTRA_CA_CERTS" ]; then
  export NODE_EXTRA_CA_CERTS="\$CA_CERT"
fi
exec "${BINARY}" "\$@"
WRAPPER
chmod +x "${TMP_LINK}"
mv -f "${TMP_LINK}" "${SYMLINK}"

echo "Installed: ${SYMLINK} -> ${BINARY}"
echo ""

# ── PATH check ────────────────────────────────────────────────────────────────

case ":${PATH}:" in
  *":${BIN_DIR}:"*)
    # Already in PATH
    ;;
  *)
    echo "NOTE: ${BIN_DIR} is not in your PATH."
    echo ""
    echo "Add one of the following to your shell profile (~/.bashrc, ~/.zshrc, etc.):"
    echo ""
    echo "  export PATH=\"\${HOME}/.local/bin:\${PATH}\""
    echo ""
    ;;
esac

# ── Preconfigured mode (USB activation) ─────────────────────────────────────

if [ -f "${SCRIPT_DIR}/config/config.json" ]; then
  CONFIG_DIR="${HOME}/.config/cloudcode"
  mkdir -p "${CONFIG_DIR}"
  if [ ! -f "${CONFIG_DIR}/config.json" ]; then
    cp "${SCRIPT_DIR}/config/config.json" "${CONFIG_DIR}/config.json"
    echo "Copied provider configuration"
  fi
fi

if [ -f "${SCRIPT_DIR}/config/activation.json" ]; then
  ACTIVATION_CODE=$(grep -o '"activation_code"\s*:\s*"[^"]*"' "${SCRIPT_DIR}/config/activation.json" | grep -o '"[^"]*"$' | tr -d '"')
  if [ -n "${ACTIVATION_CODE}" ]; then
    echo ""
    echo "Activating account..."
    "${SYMLINK}" activate "${ACTIVATION_CODE}" || echo "Activation failed. Run: cloudcode login"
  fi
fi

# ── Summary ───────────────────────────────────────────────────────────────────

echo "CloudCode ${VERSION} installed successfully."
echo ""
echo "Run:   cloudcode --version"
echo ""
echo "To uninstall:"
echo "  rm -f ${BIN_DIR}/cloudcode"
echo "  rm -rf ${INSTALL_DIR}"
