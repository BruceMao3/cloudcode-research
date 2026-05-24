# 翻译层设计原理

## 问题

Claude Code 引擎内部完全使用 Anthropic 的消息格式（messages、content blocks、stop_reason 等），所有 API 调用都通过 `@anthropic-ai/sdk` 实例。要让引擎能使用 OpenAI 兼容的 API（GPT-4o、DeepSeek、智谱、通义等），有两种思路：

**方案 A：在引擎里加分支**
在每个调用点判断 `provider === 'openai'`，走不同的代码路径。**问题**：侵入式修改遍布全代码库，上游同步成本高。

**方案 B：在 API 客户端边界做翻译**（CloudCode 采用）
保持引擎完全使用 Anthropic 格式，只在最外层 SDK 客户端做格式转换。**好处**：引擎零修改，所有定制集中在一个目录。

## 架构

```
引擎代码（无修改）
    ↓ 调用 anthropic.beta.messages.create({...})
代理对象（duck-typed，模拟 Anthropic SDK）
    ↓ 把 Anthropic 请求转成 OpenAI 请求
OpenAI 兼容 HTTP API
    ↓ 返回 OpenAI 格式响应
代理对象
    ↓ 把 OpenAI 响应转回 Anthropic 格式（流式）
引擎代码（无修改）
    ↓ 继续按 Anthropic 格式处理
```

## 关键文件

| 文件 | 职责 |
|------|------|
| `proxy.ts` | 主代理对象，duck-type 模拟 Anthropic SDK |
| `request.ts` | Anthropic 请求 → OpenAI 请求 |
| `response.ts` | OpenAI 非流式响应 → Anthropic 响应 |
| `stream.ts` | OpenAI 流式响应 → Anthropic 流事件 |
| `errors.ts` | OpenAI 错误 → Anthropic 错误（让引擎的 instanceof 检查继续工作）|

## 关键设计点

### 1. Duck Typing

代理对象只需要模仿引擎实际调用的接口子集（`beta.messages.create`、`models.list`、`countTokens`），不需要完整实现 Anthropic SDK。

引擎里有 60+ 处 `instanceof APIError` 检查，所以 `errors.ts` 用真实的 `APIError.generate()` 从 `@anthropic-ai/sdk` 包构造错误对象。

### 2. 流式状态机

OpenAI 流是 chunks of `{ delta: { content, tool_calls } }`，Anthropic 流是显式的事件序列（`message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`）。

`stream.ts` 用状态机翻译：

```
IDLE → TEXT_BLOCK → TOOL_BLOCK → ... → EMPTY_RESPONSE
```

转换的难点：
- 多个工具调用在同一个 chunk 里交错出现
- OpenAI 的工具参数是逐字符流式增量的，要拼成完整 JSON
- 空响应也要合成完整事件序列（让引擎不挂掉）

### 3. finish_reason 修复

OpenAI 即使在强制 `tool_choice: required` 的情况下，也可能返回 `finish_reason: "stop"`，但 `tool_calls` 存在。引擎期望这种情况下 `stop_reason = "tool_use"`。

`response.ts` 和 `stream.ts` 都有特殊判断：如果检测到 `tool_calls`，无视 OpenAI 的 stop 标记，强制翻译为 `tool_use`。

### 4. withResponse 链式 API

Anthropic SDK 的 `messages.create()` 返回一个特殊的 thenable，可以 `.withResponse()` 拿到原始 HTTP 响应。`proxy.ts` 必须返回同样形状的对象：

```typescript
const result = {
  then: (resolve, reject) => promise.then(resolve, reject),
  catch: (cb) => promise.catch(cb),
  finally: (cb) => promise.finally(cb),
  withResponse: () => withResponsePromise,
  asResponse: () => asResponsePromise,
}
```

### 5. max_tokens 模型限制

不同模型有不同的 `max_tokens` 上限。`gpt-4o` 是 16384，`gpt-4.1` 是 32768。引擎默认传 32000，超过 `gpt-4o` 限制会 400。

CloudCode 通过 `wellKnownModels.ts` 注册每个模型的 `maxOutputTokens`，并修改了 `context.ts` 的 `getModelMaxOutputTokens()`，让非 Claude 模型从配置读取上限而不是用硬编码的 32000。

## 配置示例

```json
{
  "activeProvider": "openai",
  "providers": {
    "openai": {
      "name": "OpenAI",
      "baseURL": "https://api.openai.com/v1",
      "apiKey": "sk-...",
      "model": "gpt-4o",
      "models": {
        "gpt-4o": { "maxInputTokens": 128000, "maxOutputTokens": 16384 }
      }
    }
  }
}
```

也可以指向任何 OpenAI 兼容的服务（DeepSeek、Moonshot、智谱、本地 Ollama 等）。

## 已知限制

1. **不支持 Anthropic 独有功能**：`thinking` blocks、`message batches`、`prompt caching` 等在 OpenAI 端不可用，请求里的这些字段会被丢弃。
2. **图片格式差异**：Anthropic 用 base64 + media_type，OpenAI 用 data URL。`request.ts` 做了转换。
3. **工具结果分块**：Anthropic 允许 `tool_result` 嵌入 `text` blocks，OpenAI 要求纯字符串。`request.ts` 把多个 text 合并成一个。

## 测试

`__tests__/` 下有完整的单元测试和 roundtrip 测试（同一个消息往返翻译应该等价）。
