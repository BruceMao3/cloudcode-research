#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="${ROOT}/dist"

R2_ENDPOINT="${R2_ENDPOINT:?R2_ENDPOINT required}"
R2_BUCKET="${R2_BUCKET:-cloudcode-releases}"
CDN_URL="${CDN_URL:-https://dl.cloudcodes.org}"

# 1. Build macOS arm64 (with notarization)
echo "=== Building macOS arm64 ==="
node "${ROOT}/scripts/build-sea.mjs" --platform darwin --arch arm64 --notarize

# 2. Build Linux x64 via Docker
echo "=== Building Linux x64 ==="
docker run --rm -v "${ROOT}":/app -w /app --platform linux/amd64 node:22-bullseye \
  bash -c "npm install --no-save esbuild postject 2>/dev/null && node scripts/build-sea.mjs --platform linux --arch x64"

# 3. Merge manifests
echo "=== Merging manifests ==="
node -e "
const fs = require('fs');
const combined = { version: '', date: '', min_version: '', files: {} };
for (const dir of fs.readdirSync('${DIST}').filter(d => fs.statSync('${DIST}/' + d).isDirectory())) {
  const mPath = '${DIST}/' + dir + '/manifest.json';
  if (!fs.existsSync(mPath)) continue;
  const m = JSON.parse(fs.readFileSync(mPath, 'utf-8'));
  combined.version = m.version;
  combined.date = m.date;
  combined.min_version = m.min_version;
  Object.assign(combined.files, m.files);
}
fs.writeFileSync('${DIST}/manifest.json', JSON.stringify(combined, null, 2));
console.log(JSON.stringify(combined, null, 2));
"

VERSION=$(node -e "console.log(JSON.parse(require('fs').readFileSync('${DIST}/manifest.json','utf-8')).version)")
echo "Version: ${VERSION}"

# 4. GPG sign manifest
echo "=== GPG signing ==="
gpg --detach-sign --armor "${DIST}/manifest.json"
echo "  Signed: ${DIST}/manifest.json.asc"

# 5. Upload to R2
echo "=== Uploading to R2 ==="
RELEASE_DIR="releases/${VERSION}"

aws s3 cp "${DIST}/manifest.json" "s3://${R2_BUCKET}/${RELEASE_DIR}/manifest.json" \
  --endpoint-url "${R2_ENDPOINT}" --region auto \
  --cache-control "public, max-age=31536000, immutable" --content-type "application/json"

aws s3 cp "${DIST}/manifest.json.asc" "s3://${R2_BUCKET}/${RELEASE_DIR}/manifest.json.asc" \
  --endpoint-url "${R2_ENDPOINT}" --region auto \
  --cache-control "public, max-age=31536000, immutable"

for tarball in "${DIST}"/*/cloudcode-*.tar.gz; do
  FNAME=$(basename "$tarball")
  echo "  Uploading ${FNAME}..."
  aws s3 cp "$tarball" "s3://${R2_BUCKET}/${RELEASE_DIR}/${FNAME}" \
    --endpoint-url "${R2_ENDPOINT}" --region auto \
    --cache-control "public, max-age=31536000, immutable"
done

# 6. Verify uploads
echo "=== Verifying ==="
for tarball in "${DIST}"/*/cloudcode-*.tar.gz; do
  FNAME=$(basename "$tarball")
  HTTP=$(curl -so /dev/null -w '%{http_code}' "${CDN_URL}/${RELEASE_DIR}/${FNAME}")
  echo "  ${FNAME}: HTTP ${HTTP}"
  [ "$HTTP" = "200" ] || { echo "VERIFY FAILED"; exit 1; }
done

# 7. Upload install.sh
echo "=== Uploading install.sh ==="
aws s3 cp "${ROOT}/scripts/install.sh" "s3://${R2_BUCKET}/install.sh" \
  --endpoint-url "${R2_ENDPOINT}" --region auto \
  --cache-control "public, max-age=60" --content-type "text/plain"

# 8. Upload GPG public key
aws s3 cp <(gpg --export --armor "CloudCode Release") "s3://${R2_BUCKET}/keys/cloudcode.asc" \
  --endpoint-url "${R2_ENDPOINT}" --region auto \
  --cache-control "public, max-age=86400" --content-type "application/pgp-keys" 2>/dev/null || true

# 9. Update latest (ALWAYS LAST)
echo "=== Updating latest ==="
aws s3 cp "${DIST}/manifest.json" "s3://${R2_BUCKET}/latest/manifest.json" \
  --endpoint-url "${R2_ENDPOINT}" --region auto \
  --cache-control "public, max-age=60" --content-type "application/json"

echo ""
echo "Released CloudCode v${VERSION}"
echo "   ${CDN_URL}/${RELEASE_DIR}/manifest.json"
echo "   Install: curl -fsSL ${CDN_URL}/install.sh | bash"
