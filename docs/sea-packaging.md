# Node.js SEA 打包流程

## 目标

把一个 Node.js 应用打包成单个可执行文件，用户不需要预装 Node.js 即可运行。最终二进制大约 130MB（包含 Node.js 运行时 + 应用代码 + 原生 addon）。

## 整体流程

```
JS/TS 源码
   ↓ esbuild bundle
单文件 cli.mjs (~20MB)
   ↓ node --experimental-sea-config
SEA blob (~24MB)
   ↓ postject inject
注入 blob 的 Node.js 二进制 (~130MB)
   ↓ codesign + notarize (macOS)
带签名+公证的可执行文件
   ↓ tar -czf
分发用 tar.gz (~47MB)
```

## 步骤详解

### 1. esbuild bundle

把整个项目（含所有依赖）打包成单个 `cli.mjs`：

```javascript
await esbuild.build({
  entryPoints: ['src/main.tsx'],
  bundle: true,
  platform: 'node',
  format: 'cjs',  // SEA 必须 CJS
  outfile: 'cli.mjs',
  external: ['sharp', 'turndown', 'fsevents'],  // 原生 addon 外置
  banner: { /* SEA bootstrap */ },
})
```

**关键点**：
- **CJS 格式**：SEA 当前不支持 ESM，必须用 CommonJS
- **原生 addon 外置**：sharp、turndown 等含 `.node` 文件的包不能 bundle，必须保留在 `node_modules/` 里
- **Bootstrap banner**：SEA 里 `require()` 被劫持，需要手动设置 `globalThis.__seaRequire = Module.createRequire(...)` 来加载外部 addon

### 2. SEA blob 生成

```bash
node --experimental-sea-config sea-config.json
```

`sea-config.json`：
```json
{
  "main": "cli.mjs",
  "output": "sea-prep.blob",
  "disableExperimentalSEAWarning": true,
  "useCodeCache": true
}
```

输出 `sea-prep.blob`，包含 V8 字节码缓存 + JS 源码。

### 3. 注入到 Node.js 二进制

```bash
npx postject node NODE_SEA_BLOB sea-prep.blob \
  --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 \
  --macho-segment-name NODE_SEA
```

postject 修改二进制的特定段，把 blob 写进去。Node.js 启动时检测 fuse，发现自己是 SEA，就执行 blob 里的代码而不是接收命令行参数。

### 4. macOS 签名 + 公证

**问题**：macOS Hardened Runtime 会阻止 V8 的 JIT 编译，需要 entitlements：

```xml
<key>com.apple.security.cs.allow-jit</key>
<true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key>
<true/>
```

签名命令：
```bash
codesign --sign "Developer ID Application: ..." \
  --options runtime --timestamp \
  --entitlements scripts/entitlements.plist \
  cloudcode
```

公证（云端验证）：
```bash
xcrun notarytool submit cloudcode.zip \
  --keychain-profile "cloudcode-profile" --wait
```

CLI 二进制无法 `staple`（仅 .app/.pkg/.dmg 可），首次运行时 macOS 在线验证。

### 5. 原生 addon 处理

`sharp`（图片处理）和 `turndown`（HTML 转换）需要平台特定的 `.node` 文件。SEA 二进制无法包含这些，必须外置：

```
dist/darwin-arm64/
├── bin/cloudcode              # SEA 二进制
└── lib/node_modules/
    ├── sharp/
    ├── @img/sharp-darwin-arm64/   # 平台 binding
    ├── @img/sharp-libvips-darwin-arm64/
    ├── turndown/
    └── fsevents/
```

Bootstrap 代码里：
```javascript
const path = require('path')
const Module = require('module')
const fs = require('fs')
const binPath = process.execPath  // /path/to/bin/cloudcode
const libPath = path.join(path.dirname(binPath), '..', 'lib', 'node_modules')
globalThis.__seaRequire = Module.createRequire(path.join(libPath, '_'))
```

esbuild 的 `sea-external` 插件把 `require('sharp')` 重写为 `globalThis.__seaRequire('sharp')`。

### 6. Wrapper 脚本（CA certs）

SEA 二进制找不到系统 CA 证书，HTTPS 请求会失败。安装时创建 wrapper：

```bash
#!/bin/bash
CA_CERT=""
[ -f /etc/ssl/cert.pem ] && CA_CERT="/etc/ssl/cert.pem"
[ -f /etc/ssl/certs/ca-certificates.crt ] && CA_CERT="/etc/ssl/certs/ca-certificates.crt"
if [ -n "$CA_CERT" ]; then export NODE_EXTRA_CA_CERTS="$CA_CERT"; fi
exec "$(dirname "$0")/../share/cloudcode/bin/cloudcode" "$@"
```

### 7. 跨平台构建

macOS arm64 在本机构建。Linux x64 用 Docker：

```bash
docker run --rm --platform linux/amd64 \
  -v "$(pwd)":/app -w /app node:22-bullseye \
  bash -c "npm install --no-save esbuild postject && node scripts/build-sea.mjs --platform linux --arch x64"
```

## 限制

1. **二进制体积大**：130MB（含完整 V8 + 标准库）
2. **启动慢**：约 200ms 解压 blob、初始化 V8
3. **不支持 worker_threads**：SEA 子进程会找不到 blob
4. **平台特定**：每个 OS/架构组合需要独立构建

## 完整代码

完整构建脚本见 [`scripts/build-sea.mjs`](../scripts/build-sea.mjs)，约 400 行，包含上述所有步骤。
