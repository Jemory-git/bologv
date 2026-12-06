/**
 * agent 目录。
 *   GET /api/agents → data: AgentInfo[]（UI 选择器与展示用）
 *
 * 只读静态定义，不触碰运行期状态；实际运行时可用的 loop 由 boot 校验过。
 */

import Router from '@koa/router'
import type { Booted } from '../context.ts'
import type { AgentInfo } from '../../shared/contracts/dto.ts'

export function createAgentsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  router.get('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const agents: AgentInfo[] = booted.agents.list().map((definition) => ({
      id: definition.id,
      name: definition.name,
      description: definition.description,
      loopKind: definition.loopKind,
    }))
    ctx.apiSuccess({ msg: 'ok', data: agents })
  })

  return router
}
