/**
 * skill API：内置 skill 只读，外置 skill 可增删改。
 *
 * GET    /            → 目录（含 scope）
 * GET    /:name       → 详情（含正文；内置也可查看）
 * POST   /            → 新建外置 skill；与已有 skill（含内置）同名则拒绝
 * PUT    /:name       → 修改外置 skill
 * DELETE /:name       → 删除外置 skill
 *
 * 写操作落盘后立即 reload 运行时目录，下一轮请求的 prompt 与 load_skill 即可见。
 */

import Router from '@koa/router'
import type { Skill, SkillCatalogService } from '@pkg/skills'
import { SKILL_NAME_PATTERN, SKILL_CATALOG_SERVICE_NAME } from '@pkg/skills'
import type { Booted } from '../context.ts'
import type { SkillCreateRequest, SkillPutRequest } from '../../shared/contracts/dto.ts'
import { ConflictError, NotFoundError, ValidationError } from '../errors.ts'
import { removeUserSkill, writeUserSkill } from '../storage/skills.ts'

/** 字段上限：skill 目录每轮进 prompt，过长会挤占 context。 */
const UI_NAME_MAX = 40
const DESCRIPTION_MAX = 200
const BODY_MAX = 20_000

export function createSkillsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  const getService = async (): Promise<SkillCatalogService> => {
    const booted = await bootedPromise
    return booted.root.require<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME)
  }

  // GET / → 目录
  router.get('/', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    ctx.apiSuccess({ msg: 'ok', data: { skills: skillsCatalog.list() } })
  })

  // GET /:name → 详情（正文 + 来源）
  router.get('/:name', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const name = requireName(ctx.params.name)
    const skill = skillsCatalog.get(name)
    const scope = skillsCatalog.scopeOf(name)
    if (skill === undefined || scope === undefined) throw new NotFoundError(`skill 不存在：${name}`)
    ctx.apiSuccess({ msg: 'ok', data: { skill: { ...skill, scope } } })
  })

  // POST / → 新建外置 skill
  router.post('/', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const body = ctx.request.body as Partial<SkillCreateRequest> | undefined
    const name = requireName(body?.name)

    // 内置与外置都不能重名：模型侧必须「一个名字对应一份 skill」。
    if (skillsCatalog.scopeOf(name) !== undefined) throw new ConflictError(`已存在同名 skill：${name}`)

    await writeUserSkill({ name, ...readDraft(body) })
    await skillsCatalog.reload()
    ctx.apiSuccess({ msg: 'ok', data: { skill: summarize(skillsCatalog, name) } })
  })

  // PUT /:name → 修改外置 skill
  router.put('/:name', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const name = requireName(ctx.params.name)
    requireEditable(skillsCatalog, name)

    await writeUserSkill({ name, ...readDraft(ctx.request.body as Partial<SkillPutRequest> | undefined) })
    await skillsCatalog.reload()
    ctx.apiSuccess({ msg: 'ok', data: { skill: summarize(skillsCatalog, name) } })
  })

  // DELETE /:name → 删除外置 skill
  router.delete('/:name', async (ctx: KoaContext) => {
    const skillsCatalog = await getService()
    const name = requireName(ctx.params.name)
    requireEditable(skillsCatalog, name)

    await removeUserSkill(name)
    await skillsCatalog.reload()
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  return router
}

// —— helpers ——

/** 信任边界：路由参数 / 请求体里的 skill 名必须格式合法，杜绝路径穿越。 */
function requireName(raw: unknown): string {
  const name = String(raw ?? '').trim()
  if (!SKILL_NAME_PATTERN.test(name) || name.length > 64) {
    throw new ValidationError('skill 名只能是 kebab-case（小写字母、数字与连字符）')
  }
  return name
}

/** 只有外置 skill 可以修改；内置 skill 返回明确冲突而不是 404，便于 UI 提示。 */
function requireEditable(skillsCatalog: SkillCatalogService, name: string): void {
  const scope = skillsCatalog.scopeOf(name)
  if (scope === undefined) throw new NotFoundError(`skill 不存在：${name}`)
  if (scope === 'builtin') throw new ConflictError(`内置 skill 不可修改：${name}`)
}

/** 读取并校验可编辑字段；所有值都是单行文本，frontmatter 才能稳定生成。 */
function readDraft(body: Partial<SkillPutRequest> | undefined): Omit<Skill, 'name'> {
  const uiName = requireText(body?.uiName, '展示名', UI_NAME_MAX)
  const description = requireText(body?.description, '适用场景', DESCRIPTION_MAX)
  const bodyText = requireText(body?.body, 'skill 正文', BODY_MAX)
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
