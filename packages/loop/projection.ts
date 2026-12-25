/**
 * ReAct 与 PAE 共用的模型历史投影。
 *
 * 两种循环都以同一份事件日志为事实源，并完整保留模型产生的文本、工具调用与结果；
 * 差别只在调用如何执行，不在历史协议。plan/*、审批与移交是界面和编排事实，
 * 计划操作本身的 tool/call、tool/result 仍会按普通模型事件回放。
 */

import type { ChatContentPart, ChatMessage } from '@pkg/models/language/types.ts'
import { referenceLabels, referenceWorkPath } from '@pkg/session'
import type { ReferenceMeta, SessionEvent } from '@pkg/session'
import type { ImageEmbedParts } from './types.ts'

export function toChatMessages(events: readonly SessionEvent[], imageEmbeds: ImageEmbedParts = new Map()): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (const event of events) {
    switch (event.type) {
      case 'user/message':
        messages.push({ role: 'user', content: toUserContent(event.text, event.references, imageEmbeds) })
        break
      case 'assistant/message':
        // 仅带思考摘要的事件是 UI 记录，不产生模型消息；工具轮的信封仍照常保留。
        if (event.text === '' && event.providerState === undefined) break
        messages.push({
          role: 'assistant',
          content: event.text,
          ...(event.providerState !== undefined ? { providerState: event.providerState } : {}),
        })
        break
      case 'tool/call': {
        // 同一模型步骤的连续调用合并为一条 assistant 消息，对应协议的 tool_calls 数组。
        const call = { id: event.callId, name: event.name, args: event.args }
        const last = messages.at(-1)
        if (last?.role === 'assistant' && belongsToToolRound(last)) {
          if (last.toolCalls === undefined) last.toolCalls = []
          last.toolCalls.push(call)
        } else {
          messages.push({ role: 'assistant', content: '', toolCalls: [call] })
        }
        break
      }
      case 'tool/result':
        messages.push({
          role: 'tool',
          content: event.content,
          toolName: event.name,
          toolCallId: event.callId,
        })
        break
      case 'run/aborted':
      case 'run/paused':
      case 'run/resumed':
      case 'agent/handoff':
      case 'plan/created':
      case 'plan/revised':
      case 'plan/item-started':
      case 'plan/item-paused':
      case 'plan/item-resumed':
      case 'plan/item-finished':
      case 'plan/aborted':
      case 'approval/requested':
      case 'approval/decided':
        break
      default:
        assertNever(event)
    }
  }
  return messages
}

/** 有引用时把文本与「锚点 + 路径」拼接；图片片段紧跟自己的锚点。 */
function toUserContent(
  text: string,
  references: ReferenceMeta[] | undefined,
  imageEmbeds: ImageEmbedParts,
): string | ChatContentPart[] {
  if (references === undefined || references.length === 0) return text

  const labels = referenceLabels(references)
  const anchors = references.map((reference, index) => referenceAnchor(index + 1, labels[index] ?? '', reference))

  if (!references.some((reference) => imageEmbeds.has(referenceWorkPath(reference)))) {
    const lines = anchors.join('\n')
    return text === '' ? lines : `${text}\n${lines}`
  }

  const content: ChatContentPart[] = []
  if (text !== '') content.push({ type: 'text', text })
  references.forEach((reference, index) => {
    content.push({ type: 'text', text: anchors[index] ?? '' })
    const part = imageEmbeds.get(referenceWorkPath(reference))
    if (part !== undefined) content.push(part)
  })
  return content
}

function referenceAnchor(index: number, label: string, reference: ReferenceMeta): string {
  return `【参考文件 #${index}：${label}「${reference.name}」】路径：${referenceWorkPath(reference)}`
}

/** 带信封、已有调用或带调用前文字的 assistant 消息都可吸收紧随其后的 tool/call。 */
function belongsToToolRound(message: ChatMessage): boolean {
  if (message.toolCalls !== undefined || message.providerState !== undefined) return true
  return typeof message.content === 'string' && message.content !== ''
}

function assertNever(value: never): never {
  throw new Error(`unhandled session event: ${JSON.stringify(value)}`)
}
