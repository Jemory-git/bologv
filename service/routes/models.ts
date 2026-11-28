/**
 * 模型配置读写。
 *   GET  /api/models             → data: Vendor[]
 *   PUT  /api/models             → data: { ok: true }
 *   GET  /api/models/preferences → data: ModelPreferences
 *   PUT  /api/models/preferences → data: { ok: true }
 */

import Router from '@koa/router'
import {
  loadModelPreferences,
  loadModels,
  parseModelPreferences,
  parseVendors,
  saveModelPreferences,
  saveModels,
} from '../storage/index.ts'
import { ValidationError } from '../errors.ts'
import type { ModelPreferencesPutRequest, ModelsPutRequest } from '../../shared/dto.ts'
import type { ModelPreferences } from '@pkg/models'
import type { Vendor } from '@pkg/models/types.ts'

export const modelsRouter = new Router()

modelsRouter.get('/', async (ctx: KoaContext) => {
  ctx.apiSuccess({ msg: 'ok', data: await loadModels() })
})

modelsRouter.put('/', async (ctx: KoaContext) => {
  const body = (ctx.request.body ?? {}) as ModelsPutRequest
  // 边界校验在服务端：前端 ModelModal 的校验只是体验，不是防线。
  let vendors: Vendor[]
  try {
    vendors = parseVendors(body.vendors)
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : String(error))
  }
  await saveModels(vendors)
  ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
})

modelsRouter.get('/preferences', async (ctx: KoaContext) => {
  ctx.apiSuccess({ msg: 'ok', data: await loadModelPreferences() })
})

modelsRouter.put('/preferences', async (ctx: KoaContext) => {
  const body = (ctx.request.body ?? {}) as ModelPreferencesPutRequest
  let preferences: ModelPreferences
  try {
    preferences = parseModelPreferences(body, await loadModels())
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : String(error))
  }
  await saveModelPreferences(preferences)
  ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
})
