/**
 * 循环注册表插件：把「有哪些编排范式可用」变成运行时表。
 *
 * 每种 loop 插件 inject 本服务后 register 自己；组合根按 agent 声明的 kind 取用。
 * 表只持有已激活的实例，loop 插件停用时凭 register 返回的 disposer 自动摘除。
 *
 * 之所以用注册表而非 provide 同名服务：ServiceContainer 禁止同名重复提供，
 * 多个循环无法各自 provide 同一个 'agentLoop'；注册表把「多实现」收纳进一张表。
 */

import type { PluginObject } from '@pkg/cordis'
import { LOOP_REGISTRY_SERVICE_NAME, type LoopKind, type LoopRegistry, type LoopService } from './types.ts'

export const loopRegistryPlugin: PluginObject = {
  name: 'loop-registry',
  apply(ctx) {
    const loops = new Map<LoopKind, LoopService>()
    ctx.provide<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME, {
      register(kind, loop) {
        if (loops.has(kind)) throw new Error(`loop "${kind}" already registered`)
        loops.set(kind, loop)
        return () => {
          // 身份守卫：只删本次注册的实例，避免误删重新注册的后来者。
          if (loops.get(kind) === loop) loops.delete(kind)
        }
      },
      get(kind) {
        return loops.get(kind)
      },
      has(kind) {
        return loops.has(kind)
      },
      list() {
        return [...loops.keys()]
      },
    })
  },
}
