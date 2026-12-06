/**
 * 项目清单读写：projects.json。
 *
 * 一个项目 = 一个工作目录路径 + 显示名；会话通过 meta.projectId 绑定到项目。
 * 始终存在一个 id 为 DEFAULT_PROJECT_ID 的默认项目：未选项目就新建的会话归它，
 * 不可删除、不可重命名，路径是应用托管的固定目录（APP_PATHS.defaultProjectDir）。
 *
 * 目录只属于项目：不存在「全局工作目录」配置，想换目录就新建项目。
 * 这样任何操作都不会悄悄改写一个已有项目的运行根。
 */

import { mkdir, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_PROJECT_ID } from '@pkg/session'
import { APP_PATHS } from '../paths.ts'
import { DEFAULT_PROJECT_NAME } from '../../shared/contracts/dto.ts'
import { readJsonFile, writeJsonFile } from './json-file.ts'
import { ValidationError } from '../errors.ts'

const PROJECTS_FILE = join(APP_PATHS.settingsDir, 'projects.json')

/** 重导出：默认项目 id 的唯一来源在 @pkg/session，storage 与路由层从这里取用。 */
export { DEFAULT_PROJECT_ID }

export interface Project {
  id: string
  name: string
  /** 工作目录绝对路径；fs 沙箱根 + shell cwd + prompt 工作目录三者同源。 */
  path: string
  createdAt: number
}

interface ProjectsFile {
  projects: Project[]
}

/** 项目 id 生成：proj-{timestamp36}-{rand6}。 */
function genProjectId(): string {
  const ts = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 8)
  return `proj-${ts}-${rand}`
}

/**
 * 默认项目目录：应用托管的固定目录，不读任何配置。
 *
 * 会话与工具的沙箱根、shell cwd、prompt 工作目录都从项目 path 派生；
 * 它必须稳定——目录变更只能通过「新建项目」发生，不能靠改一个全局配置。
 */
export async function defaultProjectDir(): Promise<string> {
  await mkdir(APP_PATHS.defaultProjectDir, { recursive: true })
  return resolve(APP_PATHS.defaultProjectDir)
}

/**
 * 读取项目清单；首次读取或清单缺失时自动创建默认项目。
 *
 * 默认项目由系统托管，名称与路径都不是用户数据：path 取固定目录，name 取内置常量，
 * 两者在加载时幂等同步（已存在但漂移即修正）。
 */
export async function loadProjects(): Promise<Project[]> {
  const file = await readJsonFile<ProjectsFile>(PROJECTS_FILE, { projects: [] }, parseProjects)
  const projects = [...file.projects]
  const managedPath = await defaultProjectDir()
  const def = projects.find((p) => p.id === DEFAULT_PROJECT_ID)
  if (def === undefined) {
    projects.unshift({ id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, path: managedPath, createdAt: Date.now() })
    await writeJsonFile(PROJECTS_FILE, { projects })
  } else if (def.path !== managedPath || def.name !== DEFAULT_PROJECT_NAME) {
    def.path = managedPath
    def.name = DEFAULT_PROJECT_NAME
    await writeJsonFile(PROJECTS_FILE, { projects })
  }
  return projects
}

/** 读取单个项目；不存在返回 undefined。 */
export async function getProject(id: string): Promise<Project | undefined> {
  const projects = await loadProjects()
  return projects.find((p) => p.id === id)
}

/** 读取默认项目。 */
export async function getDefaultProject(): Promise<Project> {
  const projects = await loadProjects()
  const def = projects.find((p) => p.id === DEFAULT_PROJECT_ID)
  if (def === undefined) throw new Error('默认项目丢失：projects.json 数据损坏')
  return def
}

export interface CreateProjectInput {
  name: string
  path: string
}

/** 新建项目：名称非空、路径必须是已存在的绝对目录。 */
export async function createProject(input: CreateProjectInput): Promise<Project> {
  const name = input.name.trim()
  if (name === '') throw new ValidationError('项目名称不能为空')
  const path = await assertProjectPath(input.path)

  const projects = await loadProjects()
  const project: Project = { id: genProjectId(), name, path, createdAt: Date.now() }
  projects.push(project)
  await writeJsonFile(PROJECTS_FILE, { projects })
  return project
}

/** 重命名项目；默认项目不可重命名。 */
export async function renameProject(id: string, name: string): Promise<Project> {
  if (id === DEFAULT_PROJECT_ID) throw new ValidationError('默认项目不可重命名')
  const trimmed = name.trim()
  if (trimmed === '') throw new ValidationError('项目名称不能为空')

  const projects = await loadProjects()
  const target = projects.find((p) => p.id === id)
  if (target === undefined) throw new ValidationError(`项目不存在：${id}`)
  target.name = trimmed
  await writeJsonFile(PROJECTS_FILE, { projects })
  return target
}

/**
 * 删除项目；默认项目不可删除。
 * 只移除项目记录本身；其下会话由调用方一并删除（路由层级联）。
 */
export async function removeProject(id: string): Promise<void> {
  if (id === DEFAULT_PROJECT_ID) throw new ValidationError('默认项目不可删除')
  const projects = await loadProjects()
  const next = projects.filter((p) => p.id !== id)
  if (next.length === projects.length) throw new ValidationError(`项目不存在：${id}`)
  await writeJsonFile(PROJECTS_FILE, { projects: next })
}

// —— helpers ——

/** 校验项目路径：非空、绝对、已存在的目录；返回规范化绝对路径。 */
async function assertProjectPath(input: string): Promise<string> {
  const value = input.trim()
  if (value === '') throw new ValidationError('项目路径不能为空')
  if (!isAbsolute(value)) throw new ValidationError('项目路径必须是绝对路径')
  if (!(await isDirectory(value))) throw new ValidationError(`目录不存在或不可访问：${value}`)
  return resolve(value)
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function parseProjects(raw: unknown): ProjectsFile {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('projects.json must be an object')
  }
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.projects)) throw new Error('projects.json.projects must be an array')
  const projects: Project[] = []
  for (const item of record.projects) {
    if (!isProjectLike(item)) throw new Error('projects.json: invalid project entry')
    projects.push({ id: item.id, name: item.name, path: item.path, createdAt: item.createdAt })
  }
  return { projects }
}

function isProjectLike(raw: unknown): raw is Project {
  if (typeof raw !== 'object' || raw === null) return false
  const r = raw as Record<string, unknown>
  return (
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    typeof r.path === 'string' &&
    typeof r.createdAt === 'number'
  )
}
