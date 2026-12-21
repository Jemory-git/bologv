/**
 * 设置读写。
 *   GET  /api/settings/plugins    → data: PluginSettingsResponse
 *   PUT  /api/settings/plugins    → data: PluginSettingsPutResponse
 *   GET  /api/settings/sandbox    → data: SandboxSettingsResponse（含 installState）
 *   PUT  /api/settings/sandbox    → data: SandboxSettingsPutResponse
 *   POST /api/settings/sandbox/install → data: SandboxInstallResponse（Windows 组件安装，异步发起）
 *
 * 插件启用状态与信任记录存放在 userData/settings/plugins.json。
 * 只持久化可切换插件的启用状态；fixed 插件永远启用，不写入。
 *
 * 沙箱设置（sandbox.json）：档位 + 审批策略 + srt-win 路径。
 * PUT 是局部更新（与磁盘现值合并后整体校验）；切档可能触发分钟级重新初始化，
 * 因此 setMode 异步发起、立即返回，保护状态经 sandbox/status IPC 回流 UI。
 *
 * 这里没有「工作目录」：目录属于项目（见 storage/projects.ts），全局工作目录这一层已取消。
 */

import Router from '@koa/router'
import { loadPluginSettings, loadSandboxConfig, savePluginSettings, saveSandboxConfig, parseSandboxSettings } from '../storage/index.ts'
import { ConflictError, ValidationError } from '../errors.ts'
import type { PluginSettings } from '../storage/plugins.ts'
import type { Booted } from '../context.ts'
import type { PluginSettingsPutRequest, SandboxSettingsPutRequest } from '../../shared/contracts/dto.ts'

export function createSettingsRouter(bootedPromise: Promise<Booted>): Router {
  const router = new Router()

  router.get('/plugins', async (ctx: KoaContext) => {
    const data = await loadPluginSettings()
    ctx.apiSuccess({ msg: 'ok', data: { enabled: data.enabled, trusted: data.trusted } })
  })

  router.put('/plugins', async (ctx: KoaContext) => {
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

  router.get('/sandbox', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const settings = await loadSandboxConfig()
    ctx.apiSuccess({
      msg: 'ok',
      data: { settings, status: booted.sandbox.status(), installState: booted.sandbox.installState() },
    })
  })

  // Windows 组件安装：异步发起立即返回（一次 UAC + 授权可能分钟级）；
  // 结果经 sandbox/status 回流，UI 重拉 GET 取安装状态。重复发起 409。
  router.post('/sandbox/install', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    if (process.platform !== 'win32') throw new ValidationError('仅 Windows 需要安装系统沙箱组件')
    if (booted.sandbox.installState().installing) throw new ConflictError('安装已在进行中')
    booted.sandbox.installWindows()
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  router.put('/sandbox', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const body = (ctx.request.body ?? {}) as SandboxSettingsPutRequest
    const current = await loadSandboxConfig()
    // 局部更新：只覆盖显式提交的字段（JSON 里不存在的键不会带 undefined），
    // 合并后走与读取同一份形状校验——非法值显式报错，不静默回退。
    const patch: Record<string, unknown> = { ...current }
    if (body.mode !== undefined) patch.mode = body.mode
    if (body.approvalPolicy !== undefined) patch.approvalPolicy = body.approvalPolicy
    if (body.srtWinPath !== undefined) patch.srtWinPath = body.srtWinPath
    if (body.network !== undefined) patch.network = body.network
    const merged = parseSandboxSettings(patch)
    await saveSandboxConfig(merged)
    booted.approval.reload(merged.approvalPolicy ?? 'ask-dangerous')
    // 网络策略热更新（updateConfig+在飞重注册，秒级）；缺省语义与 provider 构造一致。
    if (JSON.stringify(merged.network) !== JSON.stringify(current.network)) {
      booted.sandbox.setNetwork(merged.network ?? { policy: 'allowlist', allowedDomains: [] })
    }
    if (merged.mode !== current.mode) {
      // 切档可能重新初始化（Windows 首授权分钟级）：异步发起，失败由提供方降级并发
      // sandbox/status 事件明示，HTTP 不阻塞等待；catch 只防未处理拒绝。
      void booted.sandbox.setMode(merged.mode).catch((error) => {
        console.error('[settings] 沙箱切档失败：', error)
      })
    }
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  return router
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new ValidationError(`${field} must be an array of strings`)
  }
  return value as string[]
}