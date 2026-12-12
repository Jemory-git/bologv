/**
 * agent 目录。
 *   GET /api/agents → data: AgentInfo[]（UI 选择器与展示用）
 *
 * 全目录透出（含 executor）并带 role：选择器只取 conversation，
 * skill 归属等场景需要完整目录。只读静态定义，不触碰运行期状态。
 */

import Router from '@koa/router'
import type { Booted } from '../context.ts'
import type { AgentInfo } from '../../shared/contracts/dto.ts'

export function createAgentsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  router.get('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    // conversation 在前：UI 的默认 agent 取目录首项。
    const agents: AgentInfo[] = [
      ...booted.agents.list().map((definition) => ({
        id: definition.id,
        name: definition.name,
        description: definition.description,
        role: 'conversation' as const,
      })),
      ...booted.agents.executors().map((definition) => ({
        id: definition.id,
        name: definition.name,
        description: definition.description,
        role: 'executor' as const,
      })),
    ]
    ctx.apiSuccess({ msg: 'ok', data: agents })
  })

  return router
}
