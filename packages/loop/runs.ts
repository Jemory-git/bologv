/**
 * 运行态插件：持有「每个会话此刻在做什么」，并把它广播出去。
 *
 * 为什么单独成服务而不是让循环直接 emit：
 *   - 快照要能被 HTTP 读到（刷新后恢复运行态），必须有唯一的持有者；
 *   - 同阶段同动作内的进度更新要沿用同一个 since，调用方不该自己记；
 *   - 取消也挂在同一个条目上：controller 与状态同源，abort 不需要再找第二处。
 *
 * 这里刻意只管「运行」不管「占用」：会话实例是否被占用仍由 sessionManager 记录，
 * 那是持久化域的实例生命周期问题，两件事不合并，避免 session 反向依赖 loop。
 */

import type { PluginObject } from '@pkg/cordis'
import {
  RUNS_SERVICE_NAME,
  type RunHandle,
  type RunStatus,
  type RunStatusPatch,
  type RunToolStatus,
  type Runs,
} from './types.ts'

interface RunEntry {
  /** 最新快照；null 表示「在跑但尚未发出首个快照」。 */
  status: RunStatus | null
  controller: AbortController
  /** callId → 在跑工具；phase 切离 'tool' 时清空，按 callId 合并，支持并行多工具。 */
  tools: Map<string, RunToolStatus>
}

export const runsPlugin: PluginObject = {
  name: 'runs',
  apply(ctx) {
    /** sessionId → 运行条目。条目存在即代表运行中，end 即删，不在内存里积累历史状态。 */
    const entries = new Map<string, RunEntry>()

    ctx.provide<Runs>(RUNS_SERVICE_NAME, {
      begin({ sessionId, turn }): RunHandle {
        const controller = new AbortController()
        // 先占位再上报：begin 到首个快照之间也有「运行中」这个事实，刷新恢复要靠它。
        const entry: RunEntry = { status: null, controller, tools: new Map() }
        entries.set(sessionId, entry)

        let latest: RunStatus | undefined
        const publish = (status: RunStatus): void => {
          latest = status
          entry.status = status
          ctx.emit('run/status', status)
        }

        return {
          signal: controller.signal,

          update(step, patch: RunStatusPatch): void {
            // phase === 'tool' 时按 callId 合并单个工具；切到 thinking/idle 即清空集合。
            // 并行工具各自上报只更新自己那一项，互不覆盖，广播的 tools 数组始终是全量在跑集合。
            if (patch.phase === 'tool') {
              if (patch.tool !== undefined) {
                entry.tools.set(patch.tool.callId, { ...patch.tool })
              }
            } else {
              entry.tools.clear()
            }
            const plan = patch.plan ?? latest?.plan
            publish({
              sessionId,
              turn,
              step,
              phase: patch.phase,
              tools: [...entry.tools.values()],
              ...(plan !== undefined ? { plan } : {}),
            })
          },

          end(): void {
            entry.tools.clear()
            // 从未上报过状态就不必广播：UI 侧本来就没有可清除的条目。
            if (latest !== undefined) {
              publish({ sessionId, turn, step: latest.step, phase: 'idle', tools: [] })
            }
            entries.delete(sessionId)
          },
        }
      },

      current(sessionId: string): RunStatus | undefined {
        return entries.get(sessionId)?.status ?? undefined
      },

      isRunning(sessionId: string): boolean {
        return entries.has(sessionId)
      },

      abort(sessionId: string): boolean {
        const entry = entries.get(sessionId)
        if (entry === undefined) return false
        entry.controller.abort()
        return true
      },
    })
  },
}
