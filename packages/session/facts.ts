/**
 * 会话摘要的只读推导。
 *
 * 列表等场景只需要「标题 / 最后活跃时间 / 预览」，不应该为此
 * 创建 Session、抢写者锁、把整份日志常驻内存。
 * 这里直接从 meta.json + 日志文件推导，必要时复用驻留实例的内存事件。
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readSessionMeta } from './meta.ts'
import { LOG_FILE_NAME, parseLog } from './stores/jsonl.ts'
import type { SessionEvent, SessionFacts } from './types.ts'

/** 从事件数组推导摘要事实；title / agentId / projectId 由调用方提供（取自 meta）。 */
export function factsFromEvents(
  id: string,
  events: readonly SessionEvent[],
  title: string | null,
  agentId: string,
  projectId: string,
): SessionFacts {
  let firstUserText: string | null = null
  let lastPreview = ''
  let lastActive = 0

  for (const event of events) {
    lastActive = event.ts
    if (firstUserText === null && event.type === 'user/message') firstUserText = event.text
    // 空文本 assistant 事件仅携带推理信封，不作为列表预览；中止通知是用户最后看到的内容，计入预览。
    if (event.type === 'user/message' || (event.type === 'assistant/message' && event.text !== '')) {
      lastPreview = event.text
    }
    if (event.type === 'run/aborted') lastPreview = event.text
  }

  return { id, title, agentId, projectId, firstUserText, lastPreview, lastActive }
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
  const title = typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title : null
  return factsFromEvents(id, events, title, meta.agentId, meta.projectId)
}
