/**
 * 技能 API：只读目录。
 *
 * GET /api/skills → 全部技能的元信息（name + description）
 *
 * 技能是 agent 随包发布的静态资产，用户不能增删，因此没有写接口。
 */

import Router from '@koa/router'
import type { Booted } from '../../boot.ts'
import { SKILLS_CATALOG_SERVICE_NAME, type SkillCatalog } from '@pkg/tools'

export function createSkillsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  // GET / → 技能目录
  router.get('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    // 技能由 agent 提供；没有 agent 注册该服务时返回空列表。
    const skillsCatalog = booted.root.get<SkillCatalog>(SKILLS_CATALOG_SERVICE_NAME)
    ctx.apiSuccess({ msg: 'ok', data: { skills: skillsCatalog?.list() ?? [] } })
  })

  return router
}
