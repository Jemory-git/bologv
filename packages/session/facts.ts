/**
 * 会话摘要的只读推导。
 *
 * 列表等场景只需要「标题 / 最后活跃时间 / 预览」，不应该为此
 * 创建 Session、抢写者锁、把整份日志常驻内存。
 * 这里直接从 meta.json + 日志文件推导，必要时复用驻留实例的内存事件。
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readSessionMeta, type SessionMeta } from './meta.ts'
import { LOG_FILE_NAME, parseLog } from './stores/jsonl.ts'
import type { SessionEvent, SessionFacts } from './types.ts'

/** 从事件数组推导摘要事实；身份字段（title / originAgentId / projectId / parentId）取自 meta。 */
export function factsFromEvents(id: string, events: readonly SessionEvent[], meta: SessionMeta): SessionFacts {
  let firstUserText: string | null = null
  let lastPreview = ''
  let lastActive = 0
  let currentAgentId = meta.agentId

  for (const event of events) {
    lastActive = event.ts
    if (firstUserText === null && event.type === 'user/message') firstUserText = event.text
    // 移交链按序推进：最后一条 handoff 的接收方就是当前 agent。
    if (event.type === 'agent/handoff') currentAgentId = event.to
    // 空文本 assistant 事件仅携带推理信封，不作为列表预览。
    // 中止事件同样不计入：它已落盘供排查，但界面暂不展示中止信息。
    if (event.type === 'user/message' || (event.type === 'assistant/message' && event.text !== '')) {
      lastPreview = event.text
    }
  }

  const title = typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title : null
  return {
    id,
    title,
    originAgentId: meta.agentId,
    currentAgentId,
    projectId: meta.projectId,
    parentId: meta.parentId ?? null,
    firstUserText,
    lastPreview,
    lastActive,
  }
}

/** 只读读取整个日志；文件不存在时返回空数组。不持锁。 */
export async function readLogEvents(root: string, id: string): Promise<SessionEvent[]> {
  const text = await readFile(join(root, id, LOG_FILE_NAME), 'utf8').catch((): string => '')
  return parseLog(text)
}

/** 直接从磁盘推导摘要：不创建实例、不持锁。meta.json 缺失/损坏视为数据损坏并抛错。 */
export async function readSessionFacts(root: string, id: string): Promise<SessionFacts> {
  const [meta, events] = await Promise.all([
    readSessionMeta(root, id),
    readLogEvents(root, id),
  ])
  if (meta === null) throw new Error(`会话「${id}」缺少有效的 meta.json`)
  return factsFromEvents(id, events, meta)
}
