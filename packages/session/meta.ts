/**
 * 会话元数据：<sessionsRoot>/<id>/meta.json。
 *
 * 只持久化无法从事件日志推导的信息：显示标题、创建时的 agent（origin）、项目与父会话。
 * 读取失败一律视为「没有元数据」，不阻断列表与对话。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface SessionMeta {
  /** 用户设置的标题；未重命名时不存在。 */
  title?: string
  /** 所属 agent id；创建会话时写入，之后不变。 */
  agentId: string
  /** 所属项目 id；创建会话时写入，之后不变。必需字段，缺失即视为损坏。 */
  projectId: string
  /** 父会话 id：dispatch 产生的子会话记录它；顶层会话无此字段。 */
  parentId?: string
}

function metaPath(root: string, id: string): string {
  return join(root, id, 'meta.json')
}

/** 读取元数据；文件不存在、JSON 非法或缺必需字段（agentId / projectId）时返回 null。 */
export async function readSessionMeta(root: string, id: string): Promise<SessionMeta | null> {
  try {
    const raw = JSON.parse(await readFile(metaPath(root, id), 'utf8')) as Partial<SessionMeta>
    if (typeof raw?.agentId !== 'string' || typeof raw.projectId !== 'string' || raw.projectId === '') return null
    const meta: SessionMeta = {
      agentId: raw.agentId,
      projectId: raw.projectId,
    }
    if (raw.title !== undefined) meta.title = raw.title
    if (typeof raw.parentId === 'string' && raw.parentId !== '') meta.parentId = raw.parentId
    return meta
  } catch {
    return null
  }
}

/** 写入元数据；目录不存在时自动创建。 */
export async function writeSessionMeta(root: string, id: string, meta: SessionMeta): Promise<void> {
  await mkdir(join(root, id), { recursive: true })
  await writeFile(metaPath(root, id), JSON.stringify(meta), 'utf8')
}
