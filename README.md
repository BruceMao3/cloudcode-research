# CloudCode Research

**仅供学习和研究使用。这不是一个可独立运行的项目。**

本仓库包含 CloudCode 项目（一个基于 Claude Code 引擎的多 provider 本地代码 Agent）的**定制层代码**，用于研究以下话题：

- 如何在 Claude Code 引擎上添加 OpenAI 兼容的多 provider 支持
- 翻译层（Anthropic 格式 ↔ OpenAI 格式）的实现细节
- Node.js SEA（Single Executable Application）打包流程
- 自动更新机制（manifest + GPG 验证 + CDN 分发）
- 简单的用户认证客户端（JWT + refresh token）

## 这个仓库不包含

- **Claude Code 引擎源码**。引擎本身是 [open-agent-sdk](https://github.com/BruceMao3/open-agent-sdk-fullengine) 的 fork，这里只展示在其之上的定制层。引擎架构概述见 [ARCHITECTURE.md](./ARCHITECTURE.md)。
- **任何 API 密钥、激活码、admin 凭证**。配置示例使用占位符。
- **完整的可运行环境**。代码片段是教学性质，不能直接 `npm install && run`。

## 目录结构

```
src/
├── services/
│   ├── api/openai-translator/   # Anthropic ↔ OpenAI 翻译层
│   └── config/                   # Provider 配置 + 模型默认值
├── commands/                     # CloudCode 自定义 CLI 命令
│   ├── cloudcode-update.ts       # 自动更新
│   ├── cloudcode-activate.ts     # 激活码激活
│   ├── cloudcodes-login.ts       # 用户名密码登录
│   └── cloudcodes-logout.ts
├── utils/
│   ├── auth-client.ts            # JWT 认证客户端
│   ├── update-check.ts           # 启动时后台版本检查
│   └── resolveKey.ts             # API key 解析（env / 1Password）
└── tools/
    └── WebSearchTool/braveSearch.ts  # Brave Search 集成

scripts/
├── build-sea.mjs                 # Node.js SEA 构建脚本
├── install.sh                    # CDN/离线安装脚本
├── release.sh                    # CDN 发布脚本
└── entitlements.plist            # macOS 公证 entitlements

docs/
├── translation-layer.md          # 翻译层设计原理
├── sea-packaging.md              # SEA 打包流程
└── claude-code-architecture.md   # Claude Code 引擎架构概述
```

## 阅读顺序建议

1. [ARCHITECTURE.md](./ARCHITECTURE.md) — 先了解 Claude Code 引擎整体架构
2. [docs/translation-layer.md](./docs/translation-layer.md) — 看翻译层如何让 Anthropic 格式的引擎使用 OpenAI API
3. [src/services/api/openai-translator/](./src/services/api/openai-translator/) — 阅读翻译层源码
4. [docs/sea-packaging.md](./docs/sea-packaging.md) — 了解 Node.js SEA 打包
5. [scripts/build-sea.mjs](./scripts/build-sea.mjs) — 阅读完整构建脚本

## 许可

代码片段基于上游 [open-agent-sdk](https://github.com/BruceMao3/open-agent-sdk-fullengine)（MIT），CloudCode 添加层同样以 MIT 开源用于学习目的。

**重要：本仓库的代码不构成完整产品，不提供任何形式的支持。**
