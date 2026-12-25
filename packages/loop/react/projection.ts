/**
 * ReAct 循环的历史投影：把事件日志投影成模型请求消息。
 *
 * 投影是纯函数：同一份日志 + 同一份引用解析结果，永远算出同一串消息，
 * 因此压缩、裁剪、换 provider 都只改这里，历史事实一条不动。
 * 这是「模型可见 ⟺ 已记录」的后半句。
 *
 * 投影归循环所有：plan-and-execute 需要把「各任务结果」而非完整过程喂给主模型，
 * 因此它自带投影，不复用这一份。
 */

import type { ChatContentPart, ChatMessage } from '@pkg/models/language/types.ts'
import { referenceLabels, referenceWorkPath } from '@pkg/session'
import type { ReferenceMeta, SessionEvent } from '@pkg/session'
import type { ImageEmbedParts } from '../types.ts'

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
        // 同一轮的连续调用合并为一条 assistant 消息，
        // 对应 provider 协议里 assistant.tool_calls 数组。
        // 能吸收 call 的前一条 assistant 消息有三种：携带信封的空文本事件、
        // 模型在调用前说了话（text 非空）的事件、以及已合并过调用的消息。
        const call = { id: event.callId, name: event.name, args: event.args }
        const last = messages.at(-1)
        if (last?.role === 'assistant' && belongsToToolRound(last)) {
          if (last.toolCalls === undefined) last.toolCalls = []
          last.toolCalls.push(call)
        } else {
          // 没有可吸收的前言（本轮模型没说话，或被 tool 消息隔开）：content 只能为空。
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
      // 中止通知是界面事实，不进入模型历史：本轮已结束，下一次请求从用户消息重新开始。
      case 'run/aborted':
        break
      // 移交是轮开场事实：交接说明已落在上一轮的 tool/result 里，模型读得到，不重复回放。
      case 'agent/handoff':
        break
      // plan-and-execute 的编排事实：只描述循环自身的计划状态，不属于模型可见历史。
      // ReAct 循环永远不会产生这类事件，但未来同一会话若被 PAE 接过，历史投影也要能正常跑。
      case 'plan/created':
      case 'plan/item-started':
      case 'plan/item-paused':
      case 'plan/item-resumed':
      case 'plan/item-finished':
      case 'plan/aborted':
        break
      // 审批事实：卡片由 UI 投影渲染；模型只看到拒绝时的 tool/result（ok:false），
      // 审批过程本身不进历史——与 run/aborted 同性质，是给人看的编排记录。
      case 'approval/requested':
      case 'approval/decided':
        break
      default:
        assertNever(event)
    }
  }
  return messages
}

/**
 * 有引用时把文本与「锚点 + 路径」拼接；没有引用时保持纯字符串。
 *
 * 每个引用发一条模型可见标记（含路径，供模型调工具读取）：
 *   【参考文件 #2：图片 1「cat.png」】路径：/abs/cat.png
 * 两种编号——
 *   - #2：本条消息中的全局顺序，对应 UI 列表顺序；
 *   - 图片 1：同类别内的顺序，对应「第一张图片」这类描述。
 * 标号从完整引用列表派生，与是否内嵌无关。仅当 imageEmbeds 提供图片片段（capable 模型直传）时
 * 才追加多模态内容，且图片紧跟自身锚点；文档不内嵌，由模型调 read_file 读取。
 * 内嵌表以 referenceWorkPath 为键，与锚点里的路径同一取值——锚点展示哪个快照，内嵌的就是哪份字节。
 */
function toUserContent(
  text: string,
  references: ReferenceMeta[] | undefined,
  imageEmbeds: ImageEmbedParts,
): string | ChatContentPart[] {
  if (references === undefined || references.length === 0) return text

  const labels = referenceLabels(references)
  const anchors = references.map((reference, index) => referenceAnchor(index + 1, labels[index] ?? '', reference))

  // 无图片内嵌（工具路线）：纯文本「锚点 + 路径」，模型据此调 read_file/understand_image。
  if (!references.some((reference) => imageEmbeds.has(referenceWorkPath(reference)))) {
    const lines = anchors.join('\n')
    return text === '' ? lines : `${text}\n${lines}`
  }

  // 有图片内嵌（capable 模型）：每个引用发锚点，图片片段紧跟自身锚点（标号不变量）。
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

/**
 * 该 assistant 消息是否属于「即将有工具调用」的那一轮。
 * 带信封、已合并过调用、或带文字（模型调用前常先说明意图）都算同一轮。
 */
function belongsToToolRound(message: ChatMessage): boolean {
  if (message.toolCalls !== undefined || message.providerState !== undefined) return true
  return typeof message.content === 'string' && message.content !== ''
}

function assertNever(value: never): never {
  throw new Error(`unhandled session event: ${JSON.stringify(value)}`)
}
