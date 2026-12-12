/**
 * plan-and-execute 循环的三段历史投影。
 *
 * 投影是纯函数：同一份日志 + 同一份引用解析，永远算出同一串 ChatMessage。
 * 这是「模型可见 ⟺ 已记录」的后半句——和 ReAct 的 projection 同范式，
 * 但切片规则完全不同：PAE 不让主模型看到工具过程细节，只给它目标和结论。
 *
 * 三个投影共享同一段历史前缀：所有用户消息 + 之前轮次交付给用户的答复。
 *   规划投影      → 历史前缀，**不带工具**
 *   执行项投影    → 历史前缀 + 已完成项结论 + 本项内完整工具往返，**跳过其他项**
 *   汇总投影      → 历史前缀 + done 项结论 + failed 项原因与最后进展，**不带任何工具细节**
 *
 * 历史前缀只认 assistant/message 的 textRole：过程文本（process：调用前说明、项内收尾）不是给用户的
 * 答复，按位置推断会把它们当答复回放，让后续轮次看到一堆中间过程。
 * plan/* 事件一律跳过——它们描述循环编排，不属于模型可见历史。
 */

import { referenceLabels, referenceWorkPath } from '@pkg/session'
import type { ReferenceMeta, SessionEvent } from '@pkg/session'
import type { ChatContentPart, ChatMessage } from '@pkg/models/language/types.ts'
import type { ImageEmbedParts } from '../types.ts'
import { getItemConclusion, type PlanState } from './plan.ts'

// —— 规划 ——

/**
 * 规划阶段投影：历史前缀，不带任何工具。
 */
export function planPlanningMessages(
  events: readonly SessionEvent[],
  turn: number,
  imageEmbeds: ImageEmbedParts = new Map(),
): ChatMessage[] {
  return historyMessages(events, turn, imageEmbeds)
}

// —— 执行 ——

/**
 * 某一项执行阶段的投影。
 *
 * 切片规则：
 *   1. 历史前缀（用户消息 + 之前轮次的答复）在最前
 *   2. 已完成项（status=done）的结论（来自 item-finished.conclusion）作为摘要
 *   3. 当前 itemId 的内部事件：assistant/message + tool/call + tool/result 完整保留
 *   4. 其他项的一切事件（包括它们的工具、assistant 文本）全部跳过
 *
 * 这样模型看到的上下文是「目标 + 前置结论 + 本项内的完整过程」，不会被别的项的工具输出淹没。
 */
export function planExecutingMessages(
  events: readonly SessionEvent[],
  state: PlanState,
  currentItemId: string,
  turn: number,
  imageEmbeds: ImageEmbedParts = new Map(),
): ChatMessage[] {
  const messages = historyMessages(events, turn, imageEmbeds)

  // 当前项区间先算一次：逐事件扫描分不清「项开始前」与「当前项」，第 2 项起会把前面项的完整过程也带进来。
  const range = itemRange(events, turn, currentItemId)
  for (const event of events) {
    if (event.type !== 'assistant/message' && event.type !== 'tool/call' && event.type !== 'tool/result') continue
    if (range === undefined || event.seq < range.start || (range.end !== null && event.seq > range.end)) continue
    appendModelEvent(messages, event)
  }

  // 在最新一条 user 消息之后、本项内部事件之前，注入已完成项结论摘要
  const doneConclusions = collectDoneConclusions(events, state, currentItemId, turn)
  if (doneConclusions.length > 0) {
    insertAfterLastUser(messages, {
      role: 'user',
      content: '以下是已完成步骤的结论，供你参考。聚焦当前步骤，不要重复已完成的工作：\n\n' + doneConclusions.join('\n\n---\n\n'),
    })
  }

  return messages
}

// —— 汇总 ——

/**
 * 汇总阶段投影：历史前缀 + 本轮所有项结论。**不带任何工具事件**。
 * 失败项带上原因与失败前最后进展（让最终答复如实区分已完成/未完成，不把已做完的工作报成没做）。
 */
export function planSummarizingMessages(
  events: readonly SessionEvent[],
  state: PlanState,
  turn: number,
  imageEmbeds: ImageEmbedParts = new Map(),
): ChatMessage[] {
  const messages = historyMessages(events, turn, imageEmbeds)

  // 所有完成项的结论 + 失败项的原因
  const summaries: string[] = []
  for (const item of state.items) {
    if (item.status === 'done') {
      const conclusion = getItemConclusion(events, turn, item.id)
      summaries.push(`✅ ${item.title}\n${conclusion ?? '(无产出)'}`)
    } else if (item.status === 'failed') {
      const reason = findItemFailureReason(events, turn, item.id)
      const progress = findItemLastProgress(events, turn, item.id)
      const lastResult = findItemLastToolResult(events, turn, item.id)
      let text = `❌ ${item.title}\n(未完成${reason !== undefined ? '：' + reason : ''})`
      if (progress !== undefined) text += `\n失败前最后进展：${progress}`
      // 失败项可能已取得部分数据（如读到一半的名单），不带进汇总会让最终答复把"做了大半"误报成"没做"。
      // 只给最后一条成功产出的摘要，且明确标注未经收尾核验，汇总模型据此决定部分交付或如实说明。
      if (lastResult !== undefined) text += `\n失败前已取得的工具产出（${lastResult.name}，摘要，未经收尾核验）：\n${lastResult.content}`
      summaries.push(text)
    } else {
      summaries.push(`⏭️ ${item.title}\n(跳过)`)
    }
  }

  if (summaries.length > 0) {
    messages.push({
      role: 'user',
      content: '以下是所有计划步骤的执行结果。请基于这些内容给出最终答复：\n\n' + summaries.join('\n\n---\n\n'),
    })
  }

  return messages
}

// —— 辅助 ——

/**
 * 历史前缀：所有用户消息 + 之前轮次交付给用户的答复，按事件顺序交错。
 *
 * 本轮之前的答复必须带上：否则跨轮时模型看到的是一串无人回应的用户消息，
 * 会把已经交付过的事实重新查一遍、甚至给出相互矛盾的数字。
 * 只取 turn 之前的答复——本轮的答复由本阶段产出，此刻还不存在。
 * 信封原样带回：它与这条消息是一体的，丢弃或单独伪造都会破坏协议。
 */
function historyMessages(
  events: readonly SessionEvent[],
  turn: number,
  imageEmbeds: ImageEmbedParts,
): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (const event of events) {
    if (event.type === 'user/message') {
      messages.push({ role: 'user', content: toUserContent(event.text, event.references, imageEmbeds) })
      continue
    }
    if (event.type !== 'assistant/message' || event.turn >= turn || event.textRole !== 'answer') continue
    if (event.text.trim() === '') continue
    messages.push({
      role: 'assistant',
      content: event.text,
      ...(event.providerState !== undefined ? { providerState: event.providerState } : {}),
    })
  }
  return messages
}

/**
 * 当前项在本轮事件里的 seq 区间：[item-started, item-finished]，未结束则 end 为 null。
 *
 * 必须带 turn：计划项 id 每轮都从 item-1 重新编号，跨轮取区间会把本轮事件错配到上一轮同名项。
 * 区间一次性算清，调用方按 seq 过滤——逐事件扫描分不清「项开始前」与「当前项」，
 * 会让后面的项混入前面项的工具过程。
 */
function itemRange(
  events: readonly SessionEvent[],
  turn: number,
  itemId: string,
): { start: number; end: number | null } | undefined {
  let start: number | undefined
  for (const event of events) {
    if (event.turn !== turn) continue
    if (event.type === 'plan/item-started' && event.itemId === itemId) {
      start = event.seq
      continue
    }
    if (event.type === 'plan/item-finished' && event.itemId === itemId && start !== undefined) {
      return { start, end: event.seq }
    }
  }
  return start === undefined ? undefined : { start, end: null }
}

/** 收集已完成项的结论文本（不含当前项）。 */
function collectDoneConclusions(
  events: readonly SessionEvent[],
  state: PlanState,
  currentItemId: string,
  turn: number,
): string[] {
  const conclusions: string[] = []
  for (const item of state.items) {
    if (item.id === currentItemId) break // 串行：线性顺序，遇到当前项就停
    if (item.status !== 'done') continue
    const conclusion = getItemConclusion(events, turn, item.id)
    if (conclusion) conclusions.push(`✅ ${item.title}\n${conclusion}`)
  }
  return conclusions
}

/** 取某失败项的 reason（来自本轮 plan/item-finished 事件）。 */
function findItemFailureReason(events: readonly SessionEvent[], turn: number, itemId: string): string | undefined {
  for (const event of events) {
    if (event.turn !== turn) continue
    if (event.type === 'plan/item-finished' && event.itemId === itemId && event.status === 'failed') {
      return event.reason
    }
  }
  return undefined
}

/**
 * 取某失败项失败前的最后一条非空进展文本（项内 assistant/message）。
 * 失败项没有收尾结论，若只给 reason，汇总会把「已做完大半、只是收尾超预算」误报成「没执行」；
 * 带上最后进展，最终答复才能如实区分「已完成」与「未完成」。
 */
function findItemLastProgress(events: readonly SessionEvent[], turn: number, itemId: string): string | undefined {
  const range = itemRange(events, turn, itemId)
  if (range === undefined) return undefined
  let last: string | undefined
  for (const event of events) {
    if (event.turn !== turn) continue
    if (event.seq < range.start || (range.end !== null && event.seq > range.end)) continue
    if (event.type === 'assistant/message' && event.text.trim() !== '') last = event.text
  }
  return last
}

/**
 * 取某失败项失败前最后一条成功的工具结果（摘要）。
 *
 * 失败项没有收尾结论，但可能已取得关键数据（读到一半的名单、抓到的页面）；
 * 汇总阶段若只看到 reason，会把"做了大半只是收尾超预算"误报成"没执行"。
 * 带上最后一条成功产出的摘要，汇总模型才能据此部分交付或如实说明已有数据。
 * 只取摘要（前 800 字符）并标注"未经收尾核验"，不破坏汇总不带工具细节的原则。
 */
function findItemLastToolResult(
  events: readonly SessionEvent[],
  turn: number,
  itemId: string,
): { name: string; content: string } | undefined {
  const range = itemRange(events, turn, itemId)
  if (range === undefined) return undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event === undefined) continue
    if (event.turn !== turn) continue
    if (event.seq < range.start || (range.end !== null && event.seq > range.end)) continue
    if (event.type !== 'tool/result' || event.ok !== true) continue
    const content = event.content.trim()
    if (content === '') continue
    return { name: event.name, content: content.length > 800 ? `${content.slice(0, 800)}…` : content }
  }
  return undefined
}

/** 把一个事件 append 到消息列表——复用 ReAct projection 的合并逻辑（tool/call 吸到前一个 assistant）。 */
function appendModelEvent(messages: ChatMessage[], event: SessionEvent): void {
  switch (event.type) {
    case 'assistant/message':
      if (event.text === '' && event.providerState === undefined) return
      messages.push({
        role: 'assistant',
        content: event.text,
        ...(event.providerState !== undefined ? { providerState: event.providerState } : {}),
      })
      break
    case 'tool/call': {
      const call = { id: event.callId, name: event.name, args: event.args }
      const last = messages.at(-1)
      if (last?.role === 'assistant') {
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
  }
}

/** 把结论摘要 insert 到最后一条 user 消息之后——多轮会话里第一条用户消息早已不是本轮输入。 */
function insertAfterLastUser(messages: ChatMessage[], message: ChatMessage): void {
  let index = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      index = i
      break
    }
  }
  if (index === -1) messages.push(message)
  else messages.splice(index + 1, 0, message)
}

// —— 引用处理（与 ReAct 同逻辑） ——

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
