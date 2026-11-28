/**
 * 渲染进程的视图模型：把会话事件归一化成界面可直接渲染的行。
 * 组件只依赖这里的类型，不直接解释 SessionEvent 的判别字段。
 */

import { REFERENCE_KINDS } from '@pkg/session/references.ts'
import { ARTIFACTS_DATA_KEY } from '@pkg/tools/types.ts'
import type { ReferenceKind } from '@pkg/session/references.ts'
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

/** 侧边栏会话条目：后端给出标题，前端只补展示用时间文案。 */
export interface SessionSummary {
  id: string
  title: string
  subtitle?: string
}

/**
 * 从事件里提取本轮产出的文件：只认 tool/result.data.artifacts。
 *
 * 与具体工具解耦 —— 任何工具都可以按 ARTIFACTS_DATA_KEY 上报产出，UI 不问出处。
 * data 来自磁盘日志（可能是旧版本写入的），形状不符的条目逐条跳过，不抛错、不整体丢弃。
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
