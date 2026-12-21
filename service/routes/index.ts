/**
 * 主 API 路由：组装子路由。
 *
 * 所有子路由独立 new Router，用 router.use('/xxx', sub.routes()) 挂载。
 * 子路由内部 handler 写 '/' 就对应完整路径 /api/xxx。
 */

import type Router from '@koa/router'
import type { Booted } from '../context.ts'
import { healthRouter } from './health.ts'
import { modelsRouter } from './models.ts'
import { externalPluginsRouter } from './external-plugins.ts'
import { createMainPluginsRouter } from './main-plugins.ts'
import { referencesRouter } from './references.ts'
import { createSettingsRouter } from './settings.ts'
import { createApprovalRouter } from './approval.ts'
import { createChatRouter } from './chat.ts'
import { createSessionsRouter } from './sessions.ts'
import { createProjectsRouter } from './projects.ts'
import { createAgentsRouter } from './agents.ts'
import { createSkillsRouter } from './skills.ts'
import { createToolsRouter } from './tools.ts'

export function registerApiRoutes(router: Router, bootedPromise: Promise<Booted>): void {
  router.use('/health', healthRouter.routes())
  router.use('/references', referencesRouter.routes())
  router.use('/chat', createChatRouter(bootedPromise).routes())
  router.use('/models', modelsRouter.routes())
  router.use('/external-plugins', externalPluginsRouter.routes())
  router.use('/main-plugins', createMainPluginsRouter(bootedPromise).routes())
  router.use('/settings', createSettingsRouter(bootedPromise).routes())
  router.use('/approval', createApprovalRouter(bootedPromise).routes())
  router.use('/sessions', createSessionsRouter(bootedPromise).routes())
  router.use('/projects', createProjectsRouter(bootedPromise).routes())
  router.use('/agents', createAgentsRouter(bootedPromise).routes())
  router.use('/skills', createSkillsRouter(bootedPromise).routes())
  router.use('/tools', createToolsRouter(bootedPromise).routes())
}
