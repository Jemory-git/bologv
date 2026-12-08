/**
 * projects.json 的读写原语：全量读、全量写。
 *
 * 项目清单是小数组，增量格式不值得维护；每次变更都是「读全量 → 改内存 → 写全量」。
 * 写侧用临时文件 + rename 原子替换，读者永远看不到半截内容；
 * 串行化不在这里——它属于一次变更的边界，由 manager 负责。
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 持久化记录：只存事实。默认项目标记由 id 派生，不进文件，避免出现「标记与 id 打架」。 */
export interface ProjectRecord {
  id: string
  name: string
  /** 工作目录绝对路径。 */
  dir: string
  createdAt: number
}

interface ProjectsFile {
  projects: ProjectRecord[]
}

/** 读取项目记录；文件不存在返回空数组，损坏则隔离原件后重建空清单。 */
export async function readProjectRecords(file: string): Promise<ProjectRecord[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  try {
    return parseProjectsFile(JSON.parse(text))
  } catch {
    // 写一半崩溃或手工改坏：隔离原件留待人工恢复，从空清单重建（默认项目由 manager 补齐）。
    await rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
    return []
  }
}

/** 原子写：先写同目录临时文件，再 rename 替换。 */
export async function writeProjectRecords(file: string, records: readonly ProjectRecord[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    await writeFile(tmp, JSON.stringify({ projects: records }, null, 2), 'utf8')
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

// —— helpers ——

function parseProjectsFile(raw: unknown): ProjectRecord[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('projects.json 必须是对象')
  }
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.projects)) throw new Error('projects.json.projects 必须是数组')

  const projects: ProjectRecord[] = []
  for (const item of record.projects) {
    if (!isProjectRecord(item)) throw new Error('projects.json: 存在不完整的项目记录')
    projects.push({ id: item.id, name: item.name, dir: item.dir, createdAt: item.createdAt })
  }
  return projects
}

function isProjectRecord(raw: unknown): raw is ProjectRecord {
  if (typeof raw !== 'object' || raw === null) return false
  const record = raw as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    typeof record.name === 'string' &&
    typeof record.dir === 'string' &&
    typeof record.createdAt === 'number'
  )
}
