# Claude Code 引擎架构概述

本文档概述 Claude Code 引擎（开源版本：[open-agent-sdk](https://github.com/BruceMao3/open-agent-sdk-fullengine)）的核心架构，作为理解 CloudCode 定制层的前置知识。

## 整体定位

Claude Code 是一个**命令行 AI 编程 Agent**，把语言模型的输出与本地工具调用（读文件、执行命令、编辑代码、Web 搜索等）粘合在一起，形成自主循环。引擎本身是无状态的事件流处理器，通过流式 API 与模型对话。

## 核心模块

### 1. Agent Loop（`src/query.ts`）

Agent 的核心循环：

```
用户输入 → 构建消息 → 调用模型 API → 流式解析响应
  → 检测 tool_use → 执行工具 → 把 tool_result 加入对话
  → 继续调用 API → 直到模型输出 end_turn
```

关键设计：
- **完全流式**：模型响应分块到达，工具调用边解析边执行
- **多工具并发**：同一轮可以并发触发多个工具调用
- **递归式**：每个工具结果都成为下一轮 API 调用的输入
- **可中断**：用户随时 Ctrl+C 终止，AbortController 传递到所有异步任务

### 2. API 抽象层（`src/services/api/`）

引擎只认 Anthropic 的消息格式：
- `messages[]` 包含 `text` / `tool_use` / `tool_result` blocks
- 系统消息独立的 `system` 字段
- 工具定义用 JSON Schema

API 客户端是 `@anthropic-ai/sdk` 的实例。所有重试、限流、错误转换都基于 Anthropic 错误码。

**这是 CloudCode 翻译层的接入点**：CloudCode 替换这个 SDK 客户端为一个 duck-typed 代理，内部转译到 OpenAI 格式。

### 3. 工具系统（`src/tools/`）

每个工具是一个独立模块：

```typescript
interface Tool {
  name: string
  description: string
  inputSchema: JSONSchema
  call(input, context): AsyncGenerator<ToolUseBlock>
  permissions?: PermissionConfig
}
```

内置工具包括：
- **文件操作**：FileRead, FileEdit, FileWrite
- **Shell**：Bash（带沙箱）
- **搜索**：Glob, Grep
- **Web**：WebFetch, WebSearch
- **任务**：TodoList, Task（子 Agent）
- **协议**：MCP（Model Context Protocol）服务器集成

每个工具有独立的权限模型、确认提示、错误处理。

### 4. 渲染层（`src/screens/`, `src/components/`）

基于 Ink（React for CLI）的 TUI：
- 主屏幕：`REPL.tsx` 处理用户输入和消息渲染
- 组件：消息气泡、工具调用展示、确认对话框、进度指示
- 主题：深色/浅色、可定制颜色
- 流式渲染：边收边显示，无需等待响应完成

### 5. 状态管理（`src/state/`, `src/utils/config.ts`）

- **AppState**：会话期间的内存状态（消息历史、待处理工具、用户偏好）
- **持久化配置**：`~/.config/cloudcode/config.json`
- **凭证**：`~/.config/cloudcode/credentials.json`（chmod 600）

### 6. 入口（`src/main.tsx`）

使用 Commander 注册子命令。主命令 `cloudcode` 启动 REPL；其他子命令处理一次性任务（login, update, mcp 管理等）。

`preAction` hook 在所有命令执行前运行 auth 检查、版本检查、配置加载。

## 与 Claude Code 官方 CLI 的关系

引擎是 **Claude Code 官方 CLI 的开源 fork**，移除了 Anthropic 的私有依赖（如登录系统、遥测、Anthropic-specific 限流策略），保留了完整的 Agent 循环和工具系统。

社区版本可独立运行，只需 `ANTHROPIC_API_KEY` 即可工作。

## CloudCode 在引擎之上的添加

CloudCode 在保留引擎核心的前提下，添加了以下层：

| 层 | 目录 | 用途 |
|----|------|------|
| 翻译层 | `src/services/api/openai-translator/` | Anthropic ↔ OpenAI 格式互转 |
| Provider 配置 | `src/services/config/provider.ts` | 多 provider 切换 |
| 模型注册表 | `src/services/config/wellKnownModels.ts` | 14 个常用模型的默认参数 |
| 工具配置 | `src/services/config/toolsConfig.ts` | Web 工具的开关和 API key |
| 第三方搜索 | `src/tools/WebSearchTool/braveSearch.ts` | 替代 Anthropic 内置 web search |
| 认证客户端 | `src/utils/auth-client.ts` | JWT + refresh token 流程 |
| 自动更新 | `src/commands/cloudcode-update.ts` | CDN manifest 拉取 + GPG 验证 |
| SEA 打包 | `scripts/build-sea.mjs` | Node.js Single Executable Application |

每一层都是**附加式**的，不修改引擎核心。这种设计的好处是上游引擎更新可以低成本合并。

## 进一步阅读

- [open-agent-sdk](https://github.com/BruceMao3/open-agent-sdk-fullengine) — 完整引擎源码
- [Anthropic Messages API 文档](https://docs.anthropic.com/claude/reference/messages_post)
- [Node.js SEA 文档](https://nodejs.org/api/single-executable-applications.html)
- [Model Context Protocol](https://modelcontextprotocol.io/)
