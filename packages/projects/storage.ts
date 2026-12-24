/**
 * projects.json 的读写：全量读、全量写。
 *
 * 项目清单是小数组，增量格式不值得维护；每次变更都是「读全量 → 改内存 → 写全量」。
 * 原子写与损坏隔离由 @pkg/fs 提供；串行化不在这里——它属于一次变更的边界，由 manager 负责。
 */

import { readJsonFile, writeJsonFile } from '@pkg/fs'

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

/** 读取项目记录；文件不存在返回空数组，损坏则隔离原件后从空清单重建（默认项目由 manager 补齐）。 */
export async function readProjectRecords(file: string): Promise<ProjectRecord[]> {
  const data = await readJsonFile<ProjectsFile>(file, { projects: [] }, { parse: parseProjectsFile, createIfMissing: false })
  return data.projects
}

/** 写全量项目记录。 */
export async function writeProjectRecords(file: string, records: readonly ProjectRecord[]): Promise<void> {
  await writeJsonFile(file, { projects: records })
}

// —— helpers ——

function parseProjectsFile(raw: unknown): ProjectsFile {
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
  return { projects }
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
