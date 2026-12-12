/**
 * Anthropic Messages 协议适配器。
 *
 * 认证：x-api-key + anthropic-version；system 顶层；tools 用 input_schema；
 * 工具调用/结果用 tool_use / tool_result 块；图片用 base64 source 块。
 * max_tokens 为该 API 必填，取协议层常量。
 * thinking 块原样打包信封；encode 时原样置于 assistant content 块最前。
 * thinking 文本同时提取为 reasoning 供 UI 展示（仅展示，不回传）。
 */

import { ModelResponseError } from '@pkg/models'
import type { ChatContentPart, ChatMessage, ChatRequest, LLMResult, ToolCall } from '../types.ts'
import type { ProtocolAdapter } from './types.ts'

// —— 协议层常量 ——

const MAX_TOKENS = 8192
const ANTHROPIC_VERSION = '2023-06-01'

// —— 协议内部类型（不暴露给上层）——

/** content 块异构（text / image / tool_use / tool_result / thinking 回传），统一用宽形状。 */
type Block = Record<string, unknown>

interface AnthropicResponseBlock {
  type?: string
  text?: string
  /** thinking 块的可读文本。 */
  thinking?: string
  id?: string
  name?: string
  input?: unknown
}

interface AnthropicResponse {
  content?: AnthropicResponseBlock[]
}

// —— 适配器 ——

export const anthropic: ProtocolAdapter = {
  headers(apiKey) {
    return { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION }
  },

  encode(request, modelId) {
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => toPlainText(m.content))
      .filter((text) => text !== '')
      .join('\n\n')

    const messages: Array<{ role: 'user' | 'assistant'; content: string | Block[] }> = []
    for (const m of request.messages) {
      if (m.role === 'system') continue

      if (m.role === 'tool') {
        messages.push({
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: m.toolCallId ?? '', content: toPlainText(m.content) }],
        })
        continue
      }
      if (m.role === 'user') {
        messages.push({ role: 'user', content: toUserContent(m.content) })
        continue
      }

      // assistant：信封 thinking 块原样回传，置于 content 最前，随后文本与 tool_use。
      const blocks: Block[] = [...envelopeBlocks(m)]
      const text = toPlainText(m.content)
      if (text !== '') blocks.push({ type: 'text', text })
      for (const call of m.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args })
      }
      if (blocks.length > 0) messages.push({ role: 'assistant', content: blocks })
    }

    const tools = request.tools.length > 0
      ? request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
      : undefined
    return {
      model: modelId,
      max_tokens: MAX_TOKENS,
      system: system === '' ? undefined : system,
      messages,
      // Anthropic 用 {type:'none'} 形态；只在 tools 非空时下发。
      ...(tools !== undefined
        ? { tools, tool_choice: request.toolChoice === 'none' ? { type: 'none' } : { type: 'auto' } }
        : {}),
    }
  },

  decode(raw) {
    const content = (raw as AnthropicResponse | undefined)?.content
    if (!Array.isArray(content)) throw new ModelResponseError('anthropic: 响应缺少 content 数组')

    const calls: ToolCall[] = []
    const texts: string[] = []
    const thinking: unknown[] = []
    const thoughts: string[] = []
    for (const block of content) {
      if (block?.type === 'tool_use') {
        if (typeof block.id !== 'string' || typeof block.name !== 'string') {
          throw new ModelResponseError('anthropic: tool_use 缺少 id 或 name')
        }
        if (typeof block.input !== 'object' || block.input === null || Array.isArray(block.input)) {
          throw new ModelResponseError(`anthropic: 工具 "${block.name}" 的 input 必须是 JSON 对象`)
        }
        calls.push({ id: block.id, name: block.name, args: block.input as Record<string, unknown> })
      } else if (block?.type === 'text' && typeof block.text === 'string') {
        texts.push(block.text)
      } else if (block?.type === 'thinking') {
        thinking.push(block)
        if (typeof block.thinking === 'string' && block.thinking.trim() !== '') thoughts.push(block.thinking)
      }
    }

    // vendorId 空串占位，由分发器盖章。
    const providerState = thinking.length > 0
      ? { vendorId: '', protocol: 'anthropic' as const, data: thinking }
      : undefined
    const reasoning = thoughts.length > 0 ? thoughts.join('\n\n') : undefined

    if (calls.length > 0) {
      const text = texts.join('\n\n')
      return {
        kind: 'tool_calls',
        calls,
        // 调用前的说明文字与 tool_use 同属一条 assistant 消息，不能丢。
        ...(text !== '' ? { text } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(providerState !== undefined ? { providerState } : {}),
      }
    }
    return {
      kind: 'text',
      text: texts.join('\n\n'),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(providerState !== undefined ? { providerState } : {}),
    }
  },
}

// —— encode 辅助 ——

/** 信封 data 即 thinking 块数组，原样回传。 */
function envelopeBlocks(m: ChatMessage): Block[] {
  const data = m.providerState?.data
  return Array.isArray(data) ? (data as Block[]) : []
}

function toUserContent(content: string | ChatContentPart[]): string | Block[] {
  if (typeof content === 'string') return content
  return content.map((part): Block => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    // 远端图片用 url source，由 Anthropic 自己拉取；本地图片走 base64。
    if (part.source === 'url') return { type: 'image', source: { type: 'url', url: part.url } }
    return { type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } }
  })
}

/** assistant 历史与工具结果只回传文本。 */
function toPlainText(content: string | ChatContentPart[]): string {
  if (typeof content === 'string') return content
  return content
    .filter((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}
