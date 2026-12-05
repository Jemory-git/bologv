/**
 * 主进程插件注册表：
 *   GET /api/main-plugins       → data: MainPluginsResponse（清单 + 当前状态）
 *   PUT /api/main-plugins/:id   → data: MainPluginPutResponse（切换启用）
 *
 * 启停本身不抛业务错误：失败原因写进注册表的 errors，由 plugin.error 按行返回。
 * 这里只校验「资源存在 / 可操作 / 参数合法」：
 *   id 不存在 → NotFoundError；fixed 条目 → ConflictError；enabled 非布尔 → ValidationError。
 */

import Router from '@koa/router'
import { MAIN_PLUGINS_SERVICE_NAME } from '@pkg/main-plugins'
import type { Booted } from '../../boot.ts'
import type { MainPluginsService } from '@pkg/main-plugins'
import type { MainPluginPutRequest } from '../../shared/contracts/dto.ts'
import { ConflictError, NotFoundError, ValidationError } from '../errors.ts'

export function createMainPluginsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  // GET / — 清单快照：状态直接取子 ctx，无副作用。
  router.get('/', async (ctx: KoaContext) => {
    const registry = await resolveRegistry(bootedPromise)
    ctx.apiSuccess({ msg: 'ok', data: { plugins: registry.list() } })
  })

  // PUT /:id — 启停：固定项拒绝；其余交给注册表，失败随 plugin.error 返回。
  router.put('/:id', async (ctx: KoaContext) => {
    const registry = await resolveRegistry(bootedPromise)
    const id = requireId(ctx.params.id)
    const info = registry.get(id)
    if (info === undefined) throw new NotFoundError(`主进程插件不存在：${id}`)
    if (info.fixed) throw new ConflictError(`基础插件不可停用：${id}`)

    const body = ctx.request.body as Partial<MainPluginPutRequest> | undefined
    if (typeof body?.enabled !== 'boolean') {
      throw new ValidationError('enabled 必须是布尔值')
    }

    if (body.enabled) await registry.enable(id)
    else await registry.disable(id)
    ctx.apiSuccess({ msg: 'ok', data: { plugin: registry.get(id) } })
  })

  return router
}

/** 取注册表服务：boot 完成后由 main-plugins 插件 provide，缺失属于启动异常。 */
async function resolveRegistry(bootedPromise: Promise<Booted>): Promise<MainPluginsService> {
  const booted = await bootedPromise
  const registry = booted.root.get<MainPluginsService>(MAIN_PLUGINS_SERVICE_NAME)
  if (registry === undefined) throw new NotFoundError('主进程插件服务尚未就绪')
  return registry
}

/** 信任边界：id 只做非空与去空白，注册表按自身清单判定存在性。 */
function requireId(raw: unknown): string {
  const id = String(raw ?? '').trim()
  if (id === '') throw new ValidationError('插件 id 不能为空')
  return id
}
