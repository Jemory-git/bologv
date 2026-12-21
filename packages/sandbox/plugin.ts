/**
 * 沙箱插件：读设置 → 构造 srt 提供方 → provide sandbox 服务。
 *
 * 设置由组合根注入（插件不碰文件系统）；保护状态变化经 sandbox/status 事件广播，
 * 装配层写日志、UI 显示保护等级徽标。停用时 dispose 释放会话授权与持久写根。
 */

import { APPROVAL_SERVICE_NAME, type ApprovalService } from '@pkg/approval/types.ts'
import type { PluginObject } from '@pkg/cordis'
import { SrtSandboxProvider } from './srt-provider.ts'
import { SANDBOX_SERVICE_NAME, type SandboxService, type SandboxSettings } from './types.ts'

interface SandboxPluginConfig {
  getSettings?: () => Promise<SandboxSettings>
}

export const sandboxPlugin: PluginObject = {
  name: 'sandbox',
  async apply(ctx, rawConfig) {
    const config = (rawConfig ?? {}) as SandboxPluginConfig
    const settings = (await config.getSettings?.()) ?? { mode: 'workspace' }
    const provider = new SrtSandboxProvider(settings.mode, settings.srtWinPath, (status) => {
      ctx.emit('sandbox/status', status)
    }, {
      network: settings.network,
      // 懒取 approval（其 inject sandbox 故后加载；ask 发生在命令执行中，届时必已就绪）。
      onNetworkAsk: async (input) => {
        const approval = ctx.get<ApprovalService>(APPROVAL_SERVICE_NAME)
        return approval ? approval.gateNetwork(input) : false
      },
    })
    ctx.provide<SandboxService>(SANDBOX_SERVICE_NAME, provider)
    ctx.effect(() => provider.dispose())
  },
}