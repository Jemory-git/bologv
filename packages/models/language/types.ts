/**
 * 语言任务契约：聊天能力接缝的 Service Definition + 推理信封。
 *
 * 这里刻意「只有契约、没有实现」：定义方不关心谁来实现。
 * 纯类型 + 常量，不得引入 node-only 模块（UI 侧也消费这份）。
 */

import type { LangProtocol, ModelRef } from '../types.ts'

// —— 聊天契约 ——

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

/**
 * 图片片段：内联字节或远端链接，二选一（source 区分），避免出现「两个都没有」的无效状态。
 * 内联用于本地文件与历史快照；远端链接用于厂商可直接拉取的临时地址，省一次本地读取与上传。
 */
export type ChatImagePart =
  | { type: 'image'; source: 'base64'; mimeType: string; data: string }
  | { type: 'image'; source: 'url'; url: string }

/**
 * 消息内容片段。
 * 文本与图片分开表达，由协议适配器翻译成各家的实际协议；
 * 上层与事件日志都不关心 base64 还是 URL。
 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | ChatImagePart

/**
 * 推理信封：厂商返回的、下一轮请求必须原样回传的协议私有状态
 * （如 responses 的 reasoning items、anthropic 的 thinking 块）。
 *
 * 上层不解释 data，只负责持久化与回传；
 * 协议/厂商标签匹配才回传，过滤与盖章单点在分发器（plugin.ts）。
 */
export interface ProviderState {
  /** 产生信封的厂商 id；适配器 decode 时留空串，由分发器盖章。 */
  vendorId: string
  protocol: LangProtocol
  /** 协议私有数据，原样持久化、原样回传。 */
  data: unknown
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** 纯文本用 string 表达；带参考文件时使用多段内容。 */
  content: string | ChatContentPart[]
  /** assistant 消息携带的工具调用；tool 结果消息通过 toolCallId 与之配对。 */
  toolCalls?: ToolCall[]
  toolName?: string
  toolCallId?: string
  /** assistant 消息携带的推理信封；投影原样带给适配器。 */
  providerState?: ProviderState
}

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ChatRequest {
  messages: ChatMessage[]
  tools: ToolSpec[]
  /**
   * 配置模型引用（ModelDef.id）。
   * 主对话链路由服务端解析语言默认模型后填入；工具等内部调用可自行指定。
   */
  modelRef: ModelRef
  /** 本轮的取消信号：用户取消时中止 HTTP 请求，而不是继续等模型响应。 */
  signal?: AbortSignal
}

export type LLMResult =
  | {
      kind: 'text'
      text: string
      /** 可读的思考文本（若厂商暴露）；仅用于展示，不回传给模型。 */
      reasoning?: string
      providerState?: ProviderState
    }
  | {
      kind: 'tool_calls'
      calls: ToolCall[]
      /**
       * 模型在发起调用前说的话（多数模型会先交代意图）。
       * 属于同一轮 assistant 消息的一部分，必须与 calls 一起落盘，否则用户看不到「为什么调这个工具」。
       */
      text?: string
      /** 可读的思考文本（若厂商暴露）；仅用于展示，不回传给模型。 */
      reasoning?: string
      providerState?: ProviderState
    }

/** 聊天能力唯一需要实现的接口。 */
export interface LLMService {
  chat(request: ChatRequest): Promise<LLMResult>
}

export const LLM_SERVICE_NAME = 'llm'
