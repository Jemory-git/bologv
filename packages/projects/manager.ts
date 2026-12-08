/**
 * 项目管理服务：项目清单的唯一读写入口。
 *
 * 职责边界：
 *   - 维护默认项目不变量：始终存在，名称与目录与内置定义一致（读时幂等同步）。
 *   - 串行化全部访问：变更都是「读全量 → 改内存 → 写全量」，交叉执行会互相覆盖。
 *   - 校验用户输入：项目名非空、目录必须是已存在的绝对路径。
 *
 * 不做的事：不缓存、不持有会话、不发事件。项目读写的代价是一次小 JSON 文件，
 * 缓存带来的失效问题远大于收益。
 */

import { mkdir, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { PluginObject } from '@pkg/cordis'
import {
  DefaultProjectProtectedError,
  ProjectDirInvalidError,
  ProjectNameInvalidError,
  ProjectNotFoundError,
} from './errors.ts'
import { readProjectRecords, writeProjectRecords, type ProjectRecord } from './storage.ts'
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_PROJECT_NAME,
  PROJECT_SERVICE_NAME,
  type Project,
  type ProjectManager,
  type ProjectManagerConfig,
} from './types.ts'

export const projectManagerPlugin: PluginObject = {
  name: 'project-manager',
  async apply(ctx, rawConfig) {
    const { file, defaultDir } = (rawConfig ?? {}) as unknown as ProjectManagerConfig
    if (typeof file !== 'string' || file === '') throw new Error('project-manager: 缺少必需的配置项 file')
    if (typeof defaultDir !== 'string' || defaultDir === '') throw new Error('project-manager: 缺少必需的配置项 defaultDir')

    // 默认项目目录由应用托管：启动即确保存在，默认项目的沙箱根因此永远可解析。
    const managedDir = resolve(defaultDir)
    await mkdir(managedDir, { recursive: true })

    /** 串行队列：上一步失败不阻断下一步，但下一步必须等上一步结束。 */
    let tail: Promise<unknown> = Promise.resolve()
    function serialize<T>(task: () => Promise<T>): Promise<T> {
      const run = tail.then(task, task)
      tail = run.catch(() => undefined)
      return run
    }

    /**
     * 读取清单并同步默认项目。
     *
     * 默认项目的名称与目录不是用户数据：缺失即创建，漂移即修正
     * （例如换机器后 documents 路径不同，旧记录不应继续生效）。
     */
    async function load(): Promise<ProjectRecord[]> {
      const records = await readProjectRecords(file)
      const def = records.find((record) => record.id === DEFAULT_PROJECT_ID)
      if (def === undefined) {
        const next: ProjectRecord[] = [
          { id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, dir: managedDir, createdAt: Date.now() },
          ...records,
        ]
        await writeProjectRecords(file, next)
        return next
      }
      if (def.name === DEFAULT_PROJECT_NAME && def.dir === managedDir) return records
      def.name = DEFAULT_PROJECT_NAME
      def.dir = managedDir
      await writeProjectRecords(file, records)
      return records
    }

    const projectManager: ProjectManager = {
      list: () => serialize(async () => (await load()).map(toProject)),

      get: (id) =>
        serialize(async () => {
          const record = (await load()).find((item) => item.id === id)
          return record === undefined ? null : toProject(record)
        }),

      default: () => serialize(async () => toProject(defaultOf(await load()))),

      create: (input) =>
        serialize(async () => {
          const name = normalizeName(input.name)
          const dir = await normalizeDir(input.dir)
          const record: ProjectRecord = { id: genProjectId(), name, dir, createdAt: Date.now() }
          await writeProjectRecords(file, [...(await load()), record])
          return toProject(record)
        }),

      rename: (id, name) =>
        serialize(async () => {
          if (id === DEFAULT_PROJECT_ID) throw new DefaultProjectProtectedError('重命名')
          const nextName = normalizeName(name)
          const records = await load()
          const record = records.find((item) => item.id === id)
          if (record === undefined) throw new ProjectNotFoundError(id)
          record.name = nextName
          await writeProjectRecords(file, records)
          return toProject(record)
        }),

      remove: (id) =>
        serialize(async () => {
          if (id === DEFAULT_PROJECT_ID) throw new DefaultProjectProtectedError('删除')
          const records = await load()
          const next = records.filter((item) => item.id !== id)
          if (next.length === records.length) throw new ProjectNotFoundError(id)
          await writeProjectRecords(file, next)
        }),
    }

    ctx.provide<ProjectManager>(PROJECT_SERVICE_NAME, projectManager)
  },
}

// —— helpers ——

/** 项目 id 生成：proj-{timestamp36}-{rand6}，时间戳保证按创建顺序单调。 */
function genProjectId(): string {
  const ts = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 8)
  return `proj-${ts}-${rand}`
}

/** 记录 → 对内视图：默认项目标记由 id 派生，不落盘。 */
function toProject(record: ProjectRecord): Project {
  return {
    id: record.id,
    name: record.name,
    dir: record.dir,
    createdAt: record.createdAt,
    isDefault: record.id === DEFAULT_PROJECT_ID,
  }
}

/** 取默认项目记录；load 已经保证其存在，缺失即说明不变量被绕过。 */
function defaultOf(records: readonly ProjectRecord[]): ProjectRecord {
  const record = records.find((item) => item.id === DEFAULT_PROJECT_ID)
  if (record === undefined) throw new Error('默认项目缺失：项目清单不变量被破坏')
  return record
}

/** 项目名称：去空白后必须非空。 */
function normalizeName(raw: string): string {
  const name = raw.trim()
  if (name === '') throw new ProjectNameInvalidError()
  return name
}

/** 项目目录：必须是已存在的绝对目录；返回规范化的绝对路径。 */
async function normalizeDir(raw: string): Promise<string> {
  const value = raw.trim()
  if (value === '') throw new ProjectDirInvalidError('路径不能为空')
  if (!isAbsolute(value)) throw new ProjectDirInvalidError('必须是绝对路径')
  const dir = resolve(value)
  if (!(await isDirectory(dir))) throw new ProjectDirInvalidError(`目录不存在或不可访问：${dir}`)
  return dir
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}
