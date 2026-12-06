/**
 * 设置读写。
 *   GET  /api/settings/plugins    → data: PluginSettingsResponse
 *   PUT  /api/settings/plugins    → data: PluginSettingsPutResponse
 *
 * 插件启用状态与信任记录存放在 userData/settings/plugins.json。
 * 只持久化可切换插件的启用状态；fixed 插件永远启用，不写入。
 *
 * 这里没有「工作目录」：目录属于项目（见 storage/projects.ts），全局工作目录这一层已取消。
 */

import Router from '@koa/router'
import { loadPluginSettings, savePluginSettings } from '../storage/index.ts'
import { ValidationError } from '../errors.ts'
import type { PluginSettings } from '../storage/plugins.ts'
import type { PluginSettingsPutRequest } from '../../shared/contracts/dto.ts'

export const settingsRouter = new Router()

settingsRouter.get('/plugins', async (ctx: KoaContext) => {
  const data = await loadPluginSettings()
  ctx.apiSuccess({ msg: 'ok', data: { enabled: data.enabled, trusted: data.trusted } })
})

settingsRouter.put('/plugins', async (ctx: KoaContext) => {
  const body = (ctx.request.body ?? {}) as PluginSettingsPutRequest
  const patch: Partial<PluginSettings> = {}
  // 两个字段可独立提交：启用状态与信任确认由不同交互写入，缺省字段表示不修改。
  if (body.enabled !== undefined) {
    patch.enabled = assertStringArray(body.enabled, 'enabled')
  }
  if (body.trusted !== undefined) {
    patch.trusted = assertStringArray(body.trusted, 'trusted')
  }
  await savePluginSettings(patch)
  ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
})

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new ValidationError(`${field} must be an array of strings`)
  }
  return value as string[]
}
