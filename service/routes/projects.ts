/**
 * 项目管理路由：列出 / 创建 / 重命名 / 删除。
 *
 *   GET    /api/projects       → data: ProjectInfo[]
 *   POST   /api/projects       → data: { project }（新建项目，需名称 + 已存在目录）
 *   PATCH  /api/projects/:id   → data: { project }（重命名；默认项目不可重命名）
 *   DELETE /api/projects/:id   → data: { id, removedSessionIds }（删除；其下会话一并删除）
 *
 * 删除项目是级联的：项目只是会话的容器，容器消失后其会话的工作目录也随之失去意义，
 * 因此不保留孤儿会话（与「删除文件夹」的直觉一致）。运行中的会话会阻止删除。
 *
 * 规则归属：默认项目的保护、名称与目录校验都在项目服务里；路由只做传输与级联。
 */

import Router from '@koa/router'
import { DefaultProjectProtectedError, ProjectNotFoundError } from '@pkg/projects'
import { ValidationError } from '../errors.ts'

import type { Project } from '@pkg/projects'
import type { Booted } from '../context.ts'
import type { ProjectCreateRequest, ProjectInfo, ProjectRenameRequest } from '../../shared/contracts/dto.ts'

/** 项目 id 信任边界：只允许字母数字与短横线，杜绝路径穿越。 */
const PROJECT_ID_RE = /^[A-Za-z0-9-]+$/

function requireProjectId(raw: unknown): string {
  const id = String(raw ?? '').trim()
  if (id === '' || !PROJECT_ID_RE.test(id)) throw new ValidationError('无效的项目标识')
  return id
}

/** 对内视图 → 传输视图：默认项目标记不外泄，UI 用 id 判断即可。 */
function toProjectInfo(project: Project): ProjectInfo {
  return { id: project.id, name: project.name, dir: project.dir, createdAt: project.createdAt }
}

export function createProjectsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  // GET / — 列出全部项目（默认项目在首位）。
  router.get('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const projects = await booted.projects.list()
    ctx.apiSuccess({ msg: 'ok', data: projects.map(toProjectInfo) })
  })

  // POST / — 新建项目。
  router.post('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const body = (ctx.request.body ?? {}) as Partial<ProjectCreateRequest>
    const project = await booted.projects.create({
      name: typeof body.name === 'string' ? body.name : '',
      dir: typeof body.dir === 'string' ? body.dir : '',
    })
    ctx.apiSuccess({ msg: 'ok', data: { project: toProjectInfo(project) } })
  })

  // PATCH /:id — 重命名项目（默认项目由项目服务拒绝）。
  router.patch('/:id', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const id = requireProjectId(ctx.params.id)
    const body = (ctx.request.body ?? {}) as Partial<ProjectRenameRequest>
    const project = await booted.projects.rename(id, typeof body.name === 'string' ? body.name : '')
    ctx.apiSuccess({ msg: 'ok', data: { project: toProjectInfo(project) } })
  })

  // DELETE /:id — 删除项目，其下会话一并删除。
  router.delete('/:id', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const id = requireProjectId(ctx.params.id)

    // 先确认目标：不存在或受保护时不做任何级联删除，避免删了会话却删不掉项目。
    const project = await booted.projects.get(id)
    if (project === null) throw new ProjectNotFoundError(id)
    if (project.isDefault) throw new DefaultProjectProtectedError('删除')

    const sessionIds = await booted.sessionManager.listProjectSessions(id)
    // 与单会话删除同一策略：有会话正在运行就不动手，避免运行中的工具操作落到已删目录。
    if (sessionIds.some((sid) => booted.sessionManager.isRunning(sid))) {
      ctx.apiError({ msg: '项目下有会话正在运行，暂时无法删除', errCode: 409 })
      return
    }

    for (const sid of sessionIds) await booted.sessionManager.remove(sid)
    await booted.projects.remove(id)
    ctx.apiSuccess({ msg: 'ok', data: { id, removedSessionIds: sessionIds } })
  })

  return router
}
