/**
 * 对话区投影：把会话事件与 UI 通知归一化为「用户消息 / 助手轮次 / 系统通知」。
 *
 * 助手轮次以 step 为最小单位：每步可带思考、调用前说明与 0..N 次工具调用；
 * 思考全文不在这里，只带摘要与事件 seq，由 ReasoningRow 在展开时按需读取。
 */

import { projectPlans } from '@pkg/session'
import { REFERENCE_KINDS } from '@pkg/session/references.ts'
import { ARTIFACTS_DATA_KEY, CHILD_SESSION_DATA_KEY } from '@pkg/tools/types.ts'

import type { ReferenceKind, ReferenceMeta } from '@pkg/session/references.ts'
import type { PlanItemStatus, ProtectionSnapshot, SessionEvent } from '@pkg/session'
import type { ToolArtifact } from '@pkg/tools/types.ts'
import type { ConversationEntry } from '@ui/types/view-model.ts'

/** 一次工具调用：call 事件 + 按 callId 配对的 result（尚未回灌时缺省）。 */
export interface ToolCallPair {
  call: Extract<SessionEvent, { type: 'tool/call' }>
  result?: Extract<SessionEvent, { type: 'tool/result' }>
  /** result.data 携带的子会话 id（dispatch 等委托工具产出）；有它即可下钻/内嵌渲染。 */
  childSessionId?: string
  /**
   * 审批视图列表：同一次调用可触发多次审批（危险工具卡 + 内部命令的陌生域网络卡，
   * 或并发多条子命令各自送审），按 requestId 一对多存储，互不覆盖。
   * 无 decision 且无 result = 挂起待裁决（渲染审批卡）；有 decision = 已结算（渲染裁决行）。
   */
  approvals: ApprovalView[]
}

/** 单条审批的投影视图：requested 事件到达时追加，decided 事件按 requestId 补上裁决。 */
export interface ApprovalView {
  requestId: string
  risk: string
  /** 审批对象名（'network'＝陌生域网络访问；其余为工具名）；旧记录无此字段。 */
  name?: string
  decision?: 'allow' | 'deny'
  /** abort = 用户取消或插件停用，按拒绝结算。 */
  scope?: 'once' | 'session' | 'abort'
  /** 送审时刻的保护快照；旧记录无此字段。 */
  protection?: ProtectionSnapshot
}

/** 思考事件 seq：展开时用它换取全文。 */
export interface StepReasoning {
  seq: number
}

/** 轮内一步：思考 → 说明 → 工具调用，缺省部分不渲染。 */
export interface ProcessStep {
  step: number
  reasoning?: StepReasoning
  text?: string
  calls: ToolCallPair[]
}

/** 计划项：来自 plan/created 的全量快照，状态随 item-started / item-finished 迁移。 */
export interface PlanItemView {
  id: string
  title: string
  status: PlanItemStatus
}

/** 一轮的计划视图：中止说明来自 plan/aborted，缺省表示计划未被中止。 */
export interface PlanView {
  id: string
  items: PlanItemView[]
  note?: string
  /** 规划请求的思考；展开时按 seq 读取全文。 */
  reasoning?: StepReasoning
}

/** 渲染行：用户消息 / 一轮助手输出 / 移交分隔 / 系统通知 / 子会话任务。 */
export type TranscriptRow =
  | { kind: 'notice'; text: string; tone: 'notice' | 'error' }
  | { kind: 'task'; text: string }
  | { kind: 'handoff'; from: string; to: string; reason?: string }
  | { kind: 'user'; text: string; references?: ReferenceMeta[] }
  | {
      kind: 'assistant-turn'
      steps: ProcessStep[]
      answer?: string
      /** PAE 循环产出的计划；ReAct 轮没有。 */
      plan?: PlanView
      artifacts: ToolArtifact[]
      /** 本轮仍在运行：过程块保持展开，摘要显示「处理中」。 */
      active: boolean
      /** 本轮首个事件（用户消息）的时间戳，用于计算运行总时长。 */
      startedAt: number
      /** 本轮最后一个事件的时间戳；轮内事件随运行推进递增，运行中由界面按当前时钟续算。 */
      endedAt: number
    }

/** 记录用途：主对话把首条 user 显示为用户气泡；子会话把它显示为任务行（不是用户发言）。 */
export type TranscriptVariant = 'main' | 'child'

/**
 * 把对话条目归一化成渲染行。
 *
 * 分组凭据是事件自带的 turn / step：一轮 = 一次 loop.run，一步 = 轮内一次模型请求。
 * 答案判定只看 assistant/message 的 textRole：ReAct 的收尾文本与 PAE 的汇总答复是 answer，
 * 渲染在过程块之后；调用前说明与项内收尾是 process，留在过程块里。
 * 不按「轮内最后一个无工具调用的 step」推断——那个位置假设只对 ReAct 成立。
 */
export function projectTranscript(
  entries: readonly ConversationEntry[],
  active: boolean,
  options?: { variant?: TranscriptVariant },
): TranscriptRow[] {
  const variant = options?.variant ?? 'main'
  const events = entries.flatMap((entry) => entry.kind === 'event' ? [entry.event] : [])
  const plansProjection = projectPlans(events)
  const planView = (planId: string): PlanView | undefined => {
    const state = plansProjection.plans.find((candidate) => candidate.id === planId)
    if (state === undefined) return undefined
    return {
      id: state.id,
      items: state.items.map((item) => ({ id: item.id, title: item.title, status: item.status })),
      ...(state.aborted !== null ? { note: state.aborted.text } : {}),
      ...(state.created.reasoning !== undefined ? { reasoning: { seq: state.created.seq } } : {}),
    }
  }
  const rows: TranscriptRow[] = []
  let turn: number | null = null
  let steps: ProcessStep[] = []
  let artifacts: ToolArtifact[] = []
  let plan: PlanView | undefined
  let answer: string | undefined
  /** 当前轮的首/末事件时间戳：首条事件（用户消息）到末条事件之差即运行总时长。 */
  let turnStartedAt = 0
  let turnEndedAt = 0

  /** 结清当前轮：压入一条 assistant-turn（没有内容时不占位）。 */
  const flushTurn = (): void => {
    const renderedSteps = steps.filter(
      (step) => step.reasoning !== undefined || step.text !== undefined || step.calls.length > 0,
    )
    // 只有计划、还没有任何步骤时也要占位：规划刚产出、首项尚未开始时用户就能看到计划。
    if (renderedSteps.length > 0 || answer !== undefined || plan !== undefined) {
      rows.push({
        kind: 'assistant-turn',
        steps: renderedSteps,
        ...(answer !== undefined ? { answer } : {}),
        ...(plan !== undefined ? { plan } : {}),
        artifacts,
        active: false,
        startedAt: turnStartedAt,
        endedAt: turnEndedAt,
      })
    }

    steps = []
    artifacts = []
    plan = undefined
    answer = undefined
  }

  for (const entry of entries) {
    if (entry.kind !== 'event') {
      flushTurn()
      turn = null
      rows.push({ kind: 'notice', text: entry.text, tone: entry.kind === 'error' ? 'error' : 'notice' })
      continue
    }

    const event = entry.event
    if (event.turn !== turn) {
      flushTurn()
      turn = event.turn
      turnStartedAt = event.ts
    }
    turnEndedAt = event.ts

    switch (event.type) {
      case 'user/message':
        // 子会话的输入是父 agent 下发的任务，不是用户发言：投影成任务行而非用户气泡。
        // 子会话只跑一次 run，user/message 有且仅有一条，就是任务书。
        if (variant === 'child') {
          rows.push({ kind: 'task', text: event.text })
        } else {
          rows.push({ kind: 'user', text: event.text, references: event.references })
        }
        break
      case 'assistant/message': {
        const step = ensureStep(steps, event.step)
        if (event.reasoning !== undefined) step.reasoning = { seq: event.seq }
        // 模型常在过程文本末尾输出多余换行（如「…。\n\n」）：投影时统一去掉，
        // 既避免 pre-wrap 渲染出可见空行，也避免同 step 多段拼接时换行被放大成 \n\n\n\n。
        const text = event.text.trimEnd()
        if (text === '') break
        // 答复渲染在轮次末尾，不进过程块；step 保留思考，供过程块展示「最后一步想了什么」。
        if (event.textRole === 'answer') {
          answer = answer === undefined ? text : `${answer}\n\n${text}`
        } else {
          step.text = step.text === undefined ? text : `${step.text}\n\n${text}`
        }
        break
      }
      case 'tool/call':
        ensureStep(steps, event.step).calls.push({ call: event, approvals: [] })
        break
      case 'tool/result': {
        const step = ensureStep(steps, event.step)
        const pair = step.calls.find((item) => item.call.callId === event.callId)
        if (pair !== undefined) {
          pair.result = event
          pair.childSessionId = extractChildSessionId(event)
        }
        artifacts.push(...extractArtifacts(event))
        break
      }
      // 审批事实按 callId 配对到工具调用行、按 requestId 区分同调用内的多次审批：
      // requested 渲染审批卡，decided 渲染裁决行。
      // 审批不产生新步骤，step 与发起调用一致；找不到配对（理论不该发生）就忽略。
      case 'approval/requested': {
        const pair = ensureStep(steps, event.step).calls.find(
          (item) => item.call.callId === event.callId,
        )
        // 历史恢复与实时推送可能重叠：按 requestId 判重，不重复建卡。
        if (pair !== undefined && !pair.approvals.some((a) => a.requestId === event.requestId)) {
          pair.approvals.push({
            requestId: event.requestId,
            risk: event.risk,
            name: event.name,
            ...(event.protection !== undefined ? { protection: event.protection } : {}),
          })
        }
        break
      }
      case 'approval/decided': {
        const pair = ensureStep(steps, event.step).calls.find(
          (item) => item.call.callId === event.callId,
        )
        // 只按 requestId 结算对应请求：同调用多卡时裁决不会写到别的请求上。
        const approval = pair?.approvals.find((a) => a.requestId === event.requestId)
        if (approval !== undefined) {
          approval.decision = event.decision
          approval.scope = event.scope
        }
        break
      }
      // 移交是轮开场事实：独立分隔条，声明本会话已换人接手。
      // 它同时是后续轮次的归属依据——分隔条之后的助手轮次都属于接手方。
      case 'agent/handoff':
        rows.push({
          kind: 'handoff',
          from: event.from,
          to: event.to,
          ...(event.reason !== undefined ? { reason: event.reason } : {}),
        })
        break
      // 计划是跨轮状态：任何计划事件都把对应计划的最新投影锚定到本轮。
      case 'plan/created':
      case 'plan/item-started':
      case 'plan/item-paused':
      case 'plan/item-resumed':
      case 'plan/item-finished':
      case 'plan/aborted':
        plan = planView(event.planId)
        break
      // 步数用尽的中止要让用户知道本轮没做完：先结清本轮，再压一条独立系统提示，
      // 不与模型正文混排。
      // 用户主动取消不展示：那是用户自己的动作，运行状态已有反馈。
      case 'run/aborted':
        if (event.reason === 'max-steps') {
          flushTurn()
          turn = null
          rows.push({ kind: 'notice', text: event.text, tone: 'notice' })
        }
        break
    }
  }

  flushTurn()

  // 收尾：active 只标记最后一条助手轮次；还没产生助手事件时由 Body 显示独立状态行。
  const last = rows.at(-1)
  if (active && last?.kind === 'assistant-turn') last.active = true
  return rows
}

/** 同一步的事件可能分散出现（说明、调用、回灌），统一复用同一个 step。 */
function ensureStep(steps: ProcessStep[], step: number): ProcessStep {
  const existing = steps.find((item) => item.step === step)
  if (existing !== undefined) return existing
  const created: ProcessStep = { step, calls: [] }
  steps.push(created)
  return created
}

/**
 * 从 tool/result.data 里提取子会话 id：只认 CHILD_SESSION_DATA_KEY。
 *
 * 与具体工具解耦 —— 任何工具都可以按这个键上报子会话，UI 不问出处（当前是 dispatch_agent）。
 * data 是自由形状，校验失败返回 undefined，不抛错。
 */
function extractChildSessionId(event: SessionEvent): string | undefined {
  if (event.type !== 'tool/result') return undefined
  const value = event.data?.[CHILD_SESSION_DATA_KEY]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * 从事件里提取本轮产出的文件：只认 tool/result.data.artifacts。
 *
 * 与具体工具解耦 —— 任何工具都可以按 ARTIFACTS_DATA_KEY 上报产出，UI 不问出处。
 * data 是自由形状（Record<string, unknown>），逐条校验形状，非法条目跳过、不抛错、不整体丢弃。
 */
function extractArtifacts(event: SessionEvent): ToolArtifact[] {
  if (event.type !== 'tool/result') return []
  const list = event.data?.[ARTIFACTS_DATA_KEY]
  if (!Array.isArray(list)) return []

  const artifacts: ToolArtifact[] = []
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const path = record.path
    if (typeof path !== 'string' || path === '') continue

    const artifact: ToolArtifact = {
      path,
      kind: isReferenceKind(record.kind) ? record.kind : 'doc',
      name: nonEmptyString(record.name) ?? basenameOf(path),
      mime: nonEmptyString(record.mime) ?? 'application/octet-stream',
      size: typeof record.size === 'number' && record.size >= 0 ? record.size : 0,
    }
    const url = nonEmptyString(record.url)
    if (url !== undefined) artifact.url = url
    if (typeof record.width === 'number') artifact.width = record.width
    if (typeof record.height === 'number') artifact.height = record.height
    artifacts.push(artifact)
  }
  return artifacts
}

function isReferenceKind(value: unknown): value is ReferenceKind {
  return typeof value === 'string' && (REFERENCE_KINDS as readonly string[]).includes(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] ?? path
}
