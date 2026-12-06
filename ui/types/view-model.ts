/**
 * 渲染进程的视图模型：把会话事件归一化成界面可直接渲染的行。
 * 组件只依赖这里的类型与投影函数，不直接解释 SessionEvent 的判别字段。
 */

import { REFERENCE_KINDS } from '@pkg/session/references.ts'
import { ARTIFACTS_DATA_KEY } from '@pkg/tools/types.ts'
import type { ReferenceKind, ReferenceMeta } from '@pkg/session/references.ts'
import type { SessionEvent } from '@pkg/session'
import type { ToolArtifact } from '@pkg/tools/types.ts'

/** 对话区的一条：事件、系统提示或错误。 */
export type ChatEntry =
  | { kind: 'event'; event: SessionEvent }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; text: string }

/** 一次工具调用：call 事件 + 按 callId 配对的 result（尚未回灌时缺省）。 */
export interface ToolCallPair {
  call: Extract<SessionEvent, { type: 'tool/call' }>
  result?: Extract<SessionEvent, { type: 'tool/result' }>
}

/** 渲染行：对话区按轮次与消息边界归一化后的最小可视单元。 */
export type TranscriptRow =
  | { kind: 'notice'; text: string; tone: 'notice' | 'error' }
  | { kind: 'message'; role: 'user' | 'assistant'; text: string; references?: ReferenceMeta[] }
  | { kind: 'tool-run'; calls: ToolCallPair[]; active: boolean }
  | { kind: 'artifacts'; files: ToolArtifact[] }

/** 侧边栏会话条目：后端给出标题、所属 agent 与项目；前端只补展示用时间文案，按 projectId 分组。 */
export interface SessionSummary {
  id: string
  agentId: string
  projectId: string
  title: string
  subtitle?: string
}

/**
 * 把对话条目归一化成渲染行。
 *
 * 分组凭据是事件自带的 turn / step（见 SessionInput）：一轮 = 一次 loop.run，
 * 一步 = 轮内一次模型请求，均由编排层分配，不从事件的相邻关系推断：
 *   - turn 变化是硬边界：关闭运行组、结清产出，跨轮不会串组
 *   - 运行组按 (turn, step) 划分：模型某一步没有开场白时，相邻两步的调用仍能分开
 *   - call/result 只在同一步内配对，产出在轮内累积
 *   - 提示 / 错误（UI 侧产生的条目）同样打断运行组，避免状态悬空
 *
 * pending 只决定两件事：最后一组运行过程是否标记为 active、末尾产出何时补出。
 */
export function projectTranscript(entries: readonly ChatEntry[], pending: boolean): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let turn = 0
  let run: Extract<TranscriptRow, { kind: 'tool-run' }> | null = null
  /** 当前运行组所属的步；与 run 同生命周期，null 表示没有打开的运行组。 */
  let runStep: number | null = null
  // 本轮产出：先攒着，等这条回复出现后再一次性补在它后面。
  // 位置由「回复」锚定而不是由「运行过程」锚定——成果属于这一轮的结论，不属于过程记录。
  let artifacts: ToolArtifact[] = []

  const closeRun = (): void => {
    run = null
    runStep = null
  }

  /** 把攒下的产出补成一行；没有产出时不占位。 */
  const flushArtifacts = (): void => {
    if (artifacts.length === 0) return
    rows.push({ kind: 'artifacts', files: artifacts })
    artifacts = []
  }

  /** 打开（或复用）当前运行组：连续且同一步的工具事件共享一个可折叠组。 */
  const openRun = (step: number): ToolCallPair[] => {
    if (run !== null && runStep === step) return run.calls
    run = { kind: 'tool-run', calls: [], active: false }
    runStep = step
    rows.push(run)
    return run.calls
  }

  /** 进入下一轮：先结清上一轮遗留的运行组与产出。 */
  const enterTurn = (next: number): void => {
    closeRun()
    flushArtifacts()
    turn = next
  }

  for (const entry of entries) {
    if (entry.kind !== 'event') {
      closeRun()
      flushArtifacts()
      rows.push({ kind: 'notice', text: entry.text, tone: entry.kind === 'error' ? 'error' : 'notice' })
      continue
    }

    const event = entry.event
    if (event.turn !== turn) enterTurn(event.turn)

    switch (event.type) {
      case 'user/message':
        rows.push({ kind: 'message', role: 'user', text: event.text, references: event.references })
        break
      case 'assistant/message':
        closeRun()
        // 空文本事件仅携带推理信封，不渲染空气泡；产出继续攒到真正可见的回复之后。
        if (event.text !== '') {
          rows.push({ kind: 'message', role: 'assistant', text: event.text })
          flushArtifacts()
        }
        break
      case 'tool/call':
        openRun(event.step).push({ call: event })
        break
      case 'tool/result': {
        const pair = openRun(event.step).find((item) => item.call.callId === event.callId)
        if (pair !== undefined) pair.result = event
        artifacts.push(...extractArtifacts(event))
        break
      }
    }
  }

  // 收尾：末尾仍是工具运行组就说明这一轮正在执行；否则把剩余产出补出来，不让成果随轮次丢失。
  const last = rows.at(-1)
  if (pending && last?.kind === 'tool-run') last.active = true
  else if (!pending) flushArtifacts()
  return rows
}

/**
 * 从事件里提取本轮产出的文件：只认 tool/result.data.artifacts。
 *
 * 与具体工具解耦 —— 任何工具都可以按 ARTIFACTS_DATA_KEY 上报产出，UI 不问出处。
 * data 是自由形状（Record<string, unknown>），逐条校验形状，非法条目跳过、不抛错、不整体丢弃。
 */
export function extractArtifacts(event: SessionEvent): ToolArtifact[] {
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
