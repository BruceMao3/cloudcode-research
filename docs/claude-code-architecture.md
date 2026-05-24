# Claude Code 引擎深度解析

本文档补充 [ARCHITECTURE.md](../ARCHITECTURE.md)，深入讲解 Claude Code 引擎的几个关键设计。

## Agent Loop 详解

```typescript
// 简化版本，真实代码在 src/query.ts 约 1500 行
async function* runAgentLoop(messages, tools, options) {
  while (true) {
    // 1. 调用模型 API，流式获取响应
    const stream = await anthropic.beta.messages.create({
      model: options.model,
      messages,
      tools,
      stream: true,
    })

    // 2. 累积响应内容
    let response = { content: [], stop_reason: null }
    for await (const event of stream) {
      // 边接收边渲染到 UI
      yield event
      accumulate(response, event)
    }

    // 3. 检查停止原因
    if (response.stop_reason === 'end_turn') break

    if (response.stop_reason === 'tool_use') {
      // 4. 提取所有工具调用，并发执行
      const toolCalls = response.content.filter(b => b.type === 'tool_use')
      const toolResults = await Promise.all(
        toolCalls.map(call => executeTool(call, tools))
      )

      // 5. 把工具结果加回消息历史
      messages.push({ role: 'assistant', content: response.content })
      messages.push({ role: 'user', content: toolResults })

      // 6. 循环继续，让模型基于工具结果继续推理
      continue
    }

    // max_tokens 等其他停止原因的处理...
  }
}
```

## 工具执行的权限模型

不是所有工具都能直接执行。引擎区分：

- **安全工具**：FileRead、Glob、Grep — 直接执行
- **需要确认**：FileEdit、FileWrite、Bash — 弹出确认对话框
- **沙箱模式**：Bash 在 macOS 上可启用 sandbox-exec 隔离

确认对话框是基于 Ink 的同步等待 — Agent loop 会暂停，直到用户点击 Allow/Deny。

## MCP（Model Context Protocol）

引擎支持外接 MCP 服务器，把第三方工具注入到 Agent。MCP 服务器是独立进程，通过 stdio 或 SSE 与引擎通信，提供工具列表 + 工具执行能力。

启动时引擎扫描 `~/.config/cloudcode/mcp.json`，spawn 配置的 MCP 进程，握手协议发现工具，注册到工具系统。

## 子 Agent（Task 工具）

`Task` 工具允许 Agent 启动一个子 Agent 处理特定子任务。子 Agent 是同一个进程的递归调用，但有独立的对话上下文和工具子集。常用于：

- 并行探索代码库
- 长任务分解
- 上下文窗口管理（子任务结果只传回摘要）

## 上下文管理

模型有上下文窗口限制（128K-200K tokens）。引擎实现了：

- **/compact 命令**：让模型总结当前对话，把历史压缩成摘要
- **AutoCompact**：达到窗口 80% 自动触发
- **文件追踪**：用 `read_state` 跟踪哪些文件已经在对话里，避免重复读取

## 错误恢复

Agent loop 在错误时不轻易退出：

- **API 重试**：429/500/529 用指数退避重试
- **工具错误**：把错误作为 tool_result 返回给模型，让模型决定下一步
- **max_tokens 命中**：自动用更高 max_tokens 重试一次
- **网络中断**：保留对话历史，下次启动可 resume

## 渲染细节

Ink 的渲染基于 React 协调器。每次 state 变化重新渲染，但 Ink 优化了 diff 算法只更新变化的行。

流式渲染的关键：

```typescript
function MessageBubble({ stream }) {
  const [text, setText] = useState('')
  useEffect(() => {
    const handler = (chunk) => setText(prev => prev + chunk)
    stream.on('text', handler)
    return () => stream.off('text', handler)
  }, [stream])
  return <Text>{text}</Text>
}
```

每收到一个 text delta 就 setState，触发重渲染，用户看到逐字出现的效果。

## 与官方 Claude Code 的差异

开源 fork（[open-agent-sdk](https://github.com/BruceMao3/open-agent-sdk-fullengine)）移除了：

- Anthropic 登录系统（OAuth、订阅检查）
- 内部遥测（OpenTelemetry 上报到 Anthropic）
- Bedrock/Vertex/Foundry 多云适配
- Anthropic 内部的 Tungsten（IDE 集成）

保留了：

- 完整 Agent loop
- 全部工具实现
- TUI 渲染
- MCP 支持
- 子 Agent
- /commands 系统

社区可以用任何 Anthropic API key 直接运行，也可以像 CloudCode 这样添加翻译层支持其他 provider。
