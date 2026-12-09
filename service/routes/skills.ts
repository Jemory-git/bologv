/**
 * skill API：内置 skill 只读，外置 skill 可增删改。
 *
 * GET    /            → 目录（含 scope 与 owner）
 * GET    /:name       → 详情（含正文；内置也可查看）
 * POST   /            → 新建外置 skill；归属由请求指定（shared 或 agentId），与已有 skill 同名则拒绝
 * PUT    /:name       → 修改外置 skill；归属不可改（目录位置就是归属）
 * DELETE /:name       → 删除外置 skill
 *
 * 写入语义（重名校验、落盘、写后 reload）归 skill 目录服务，本层只做参数校验与状态码映射，
 * 与 create_skill 工具调用同一套方法，不存在两份「写盘 + 刷新」实现。
 */

import Router from '@koa/router'
import type { Skill, SkillCatalogService, SkillOwner } from '@pkg/skills'
import {
  SKILL_CATALOG_SERVICE_NAME,
  SKILL_LIMITS,
  SKILL_NAME_PATTERN,
  SkillExistsError,
  SkillNotFoundError,
  SkillReadonlyError,
} from '@pkg/skills'
import type { Booted } from '../context.ts'
import type { SkillCreateRequest, SkillPutRequest } from '../../shared/contracts/dto.ts'
import { ConflictError, NotFoundError, ValidationError } from '../errors.ts'

export function createSkillsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  const booted = (): Promise<Booted> => bootedPromise
  const getService = async (): Promise<SkillCatalogService> => {
    const ready = await bootedPromise
    return ready.root.require<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME)
  }

  // GET / → 目录
  router.get('/', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    ctx.apiSuccess({ msg: 'ok', data: { skills: skillsCatalog.list() } })
  })

  // GET /:name → 详情（正文 + 来源 + 归属）
  router.get('/:name', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const name = requireName(ctx.params.name)
    const skill = skillsCatalog.get(name)
    const scope = skillsCatalog.scopeOf(name)
    const owner = skillsCatalog.ownerOf(name)
    if (skill === undefined || scope === undefined || owner === undefined) {
      throw new NotFoundError(`skill 不存在：${name}`)
    }
    ctx.apiSuccess({ msg: 'ok', data: { skill: { ...skill, scope, owner } } })
  })

  // POST / → 新建外置 skill
  router.post('/', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const body = ctx.request.body as Partial<SkillCreateRequest> | undefined
    const name = requireName(body?.name)
    const owner = requireOwner(body?.owner, await booted())

    await mapSkillError(() => skillsCatalog.create({ name, ...readDraft(body) }, owner))
    ctx.apiSuccess({ msg: 'ok', data: { skill: summarize(skillsCatalog, name) } })
  })

  // PUT /:name → 修改外置 skill（归属不变）
  router.put('/:name', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const name = requireName(ctx.params.name)

    await mapSkillError(() =>
      skillsCatalog.update({ name, ...readDraft(ctx.request.body as Partial<SkillPutRequest> | undefined) }),
    )
    ctx.apiSuccess({ msg: 'ok', data: { skill: summarize(skillsCatalog, name) } })
  })

  // DELETE /:name → 删除外置 skill
  router.delete('/:name', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const name = requireName(ctx.params.name)

    await mapSkillError(() => skillsCatalog.remove(name))
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  return router
}

// —— helpers ——

/** skill 域错误 → HTTP 语义；其余异常原样上抛，交给统一错误处理。 */
async function mapSkillError(action: () => Promise<unknown>): Promise<void> {
  try {
    await action()
  } catch (error) {
    if (error instanceof SkillExistsError || error instanceof SkillReadonlyError) throw new ConflictError(error.message)
    if (error instanceof SkillNotFoundError) throw new NotFoundError(error.message)
    throw error
  }
}

/** 信任边界：路由参数 / 请求体里的 skill 名必须格式合法，杜绝路径穿越。 */
function requireName(raw: unknown): string {
  const name = String(raw ?? '').trim()
  if (!SKILL_NAME_PATTERN.test(name) || name.length > SKILL_LIMITS.name) {
    throw new ValidationError('skill 名只能是 kebab-case（小写字母、数字与连字符）')
  }
  return name
}

/**
 * 归属校验：只接受 'shared' 或已登记的 agentId。
 * agentId 不能来自任意字符串——它直接成为目录名，未校验会导致路径穿越与孤儿目录。
 */
function requireOwner(raw: unknown, ready: Booted): SkillOwner {
  const owner = typeof raw === 'string' ? raw.trim() : ''
  if (owner === '') throw new ValidationError('缺少归属：请指定 shared 或 agentId')
  if (owner === 'shared') return owner
  if (ready.agents.get(owner) === undefined) throw new ValidationError(`未知的 agent：${owner}`)
  return owner
}

/** 读取并校验可编辑字段；所有值都是单行文本，frontmatter 才能稳定生成。 */
function readDraft(body: Partial<SkillPutRequest> | undefined): Omit<Skill, 'name'> {
  const uiName = requireText(body?.uiName, '展示名', SKILL_LIMITS.uiName)
  const description = requireText(body?.description, '适用场景', SKILL_LIMITS.description)
  const bodyText = requireText(body?.body, 'skill 正文', SKILL_LIMITS.body)
  return { uiName, description, body: bodyText }
}

function requireText(value: unknown, label: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') throw new ValidationError(`${label}不能为空`)
  if (text.length > max) throw new ValidationError(`${label}不能超过 ${max} 个字符`)
  if (text.includes('\n') && label !== 'skill 正文') throw new ValidationError(`${label}必须是单行文本`)
  return text
}

/** 写后回读：返回值与列表项同一形状，避免前后端各自拼装。 */
function summarize(skillsCatalog: SkillCatalogService, name: string) {
  const summary = skillsCatalog.list().find((item) => item.name === name)
  if (summary === undefined) throw new Error(`skill 写入后读取失败：${name}`)
  return summary
}
