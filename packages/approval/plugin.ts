/**
 * 审批插件：持有挂起请求与会话级允许记忆，provide approval 服务。
 *
 * gate 判定顺序（窄审批）：
 *   1. 分类器判非危险 → 直通（沙箱就绪时普通命令零打扰）
 *   2. 降级态（level=degraded 且 mode!=off）→ 危险必审：auto 与会话记忆均不可绕过
 *      （fail-closed：OS 强制层不可用时绝不静默放行；记忆是在强制层保护下授出的，
 *      中途降级后不再作数，恢复 active 后重新生效）
 *   3. 会话记忆命中（用户点过「本会话总是允许」）→ 直通
 *   4. policy=auto → 直通（用户显式选择自动；off 档同样按此策略——off 是显式关闭保护，
 *      审批是最后一道意图防线，auto 表示用户连这道防线也选择放行）
 *   5. 其余挂起：记 approval/requested，等 HTTP decide 或取消信号
 *
 * 会话记忆仅内存 Map，重启即失效；插件停用时全部挂起请求按 deny(abort) 结算，不留悬空循环。
 * 设置由组合根注入（插件不碰文件系统）；策略热更新走 reload。
 */

import { randomBytes } from 'node:crypto'
import type { PluginObject } from '@pkg/cordis'
import { SANDBOX_SERVICE_NAME, type SandboxService, type SandboxSettings } from '@pkg/sandbox/types.ts'
import { classifyRisk } from './classify.ts'
import {
  APPROVAL_SERVICE_NAME,
  type ApprovalDecision,
  type ApprovalGateInput,
  type ApprovalGateResult,
  type ApprovalPolicy,
  type ApprovalRequest,
  type ApprovalScope,
  type ApprovalService,
} from './types.ts'

interface ApprovalPluginConfig {
  getSettings?: () => Promise<SandboxSettings>
}

interface PendingEntry {
  request: ApprovalRequest
  record: ApprovalGateInput['record']
  setWaiting?: (waiting: boolean) => void
  resolve: (decision: ApprovalDecision) => void
  reject: (reason: unknown) => void
  /** 解绑取消监听；结算时移除，避免信号上积累失效回调。 */
  detach: () => void
}

export const approvalPlugin: PluginObject = {
  name: 'approval',
  inject: [SANDBOX_SERVICE_NAME],
  async apply(ctx, rawConfig) {
    const config = (rawConfig ?? {}) as ApprovalPluginConfig
    const settings = await config.getSettings?.()
    let policy: ApprovalPolicy = settings?.approvalPolicy ?? 'ask-dangerous'
    const sandbox = ctx.require<SandboxService>(SANDBOX_SERVICE_NAME)

    const pendingEntries = new Map<string, PendingEntry>()
    /** sessionId → 用户选择「本会话总是允许」的工具名集合。仅内存，不落盘，重启失效。 */
    const sessionAllows = new Map<string, Set<string>>()

    /** 挂起清单全量快照：任何增删都对 UI 广播，全局提示据此保持同步。 */
    const emitPending = (): void => {
      ctx.emit('approval/pending', [...pendingEntries.values()].map((entry) => entry.request))
    }

    /** 结算一条挂起请求：记裁决事实、清运行态、解绑取消监听、resolve/reject。 */
    const settle = (entry: PendingEntry, decision: ApprovalDecision, scope: ApprovalScope | 'abort'): void => {
      pendingEntries.delete(entry.request.requestId)
      entry.detach()
      entry.setWaiting?.(false)
      try {
        entry.record({
          step: entry.request.step,
          type: 'approval/decided',
          requestId: entry.request.requestId,
          callId: entry.request.callId,
          decision,
          scope,
        })
      } catch (error) {
        // 会话可能已关闭（插件停用路径）：裁决事实缺失不阻断结算，循环仍须被释放。
        console.warn('[approval] 记录裁决事实失败：', error)
      }
      // 先落 decided 再广播 pending，保证 UI 收到移除快照时内联卡已带上裁决。
      emitPending()
      if (scope === 'abort') {
        entry.reject(new DOMException('approval aborted', 'AbortError'))
      } else {
        entry.resolve(decision)
      }
    }

    ctx.provide<ApprovalService>(APPROVAL_SERVICE_NAME, {
      async gate(input) {
        const risk = classifyRisk(input.name, input.args)
        if (risk === null) return { decision: 'allow' }

        const status = sandbox.status()
        // 危险调用统一取保护快照：随裁决返回（循环附到 tool/result），送审时随 requested 落盘。
        const protection = { sandboxLevel: status.level, mode: status.mode, policy }
        // 强制层未生效且非用户显式 off（降级/待启动/初始化过渡）→ 危险必审，
        // auto 与会话记忆均不可绕过。
        const degraded = status.mode !== 'off' && status.level !== 'active'
        if (!degraded && sessionAllows.get(input.sessionId)?.has(input.name) === true) return { decision: 'allow', protection }
        if (!degraded && policy === 'auto') return { decision: 'allow', protection }

        const requestId = randomBytes(16).toString('hex')
        const request: ApprovalRequest = {
          requestId,
          sessionId: input.sessionId,
          callId: input.callId,
          name: input.name,
          uiName: input.uiName,
          args: input.args,
          risk,
          step: input.step,
          createdAt: Date.now(),
        }

        input.record({
          step: input.step,
          type: 'approval/requested',
          requestId,
          callId: input.callId,
          name: input.name,
          uiName: input.uiName,
          args: input.args,
          risk,
          protection,
        })

        // 挂起前已取消：不建挂起条目，直接记裁决并 reject，走既有中止路径。
        if (input.signal?.aborted === true) {
          try {
            input.record({ step: input.step, type: 'approval/decided', requestId, callId: input.callId, decision: 'deny', scope: 'abort' })
          } catch {
            // 会话已关闭时裁决事实可缺省。
          }
          throw input.signal.reason ?? new DOMException('aborted', 'AbortError')
        }

        input.setWaiting?.(true)

        const decision = await new Promise<ApprovalDecision>((resolve, reject) => {
          const onAbort = (): void => {
            const entry = pendingEntries.get(requestId)
            if (entry !== undefined) settle(entry, 'deny', 'abort')
          }
          const signal = input.signal
          signal?.addEventListener('abort', onAbort, { once: true })
          pendingEntries.set(requestId, {
            request,
            record: input.record,
            setWaiting: input.setWaiting,
            resolve,
            reject,
            detach: () => signal?.removeEventListener('abort', onAbort),
          })
          emitPending()
        })

        return { decision, protection }
      },

      async gateNetwork(input) {
        // 归因：先剔除已取消的候选（用户已停止/超时的命令不该再接管审批卡，
        // 否则挂起卡记到死命令的会话上，当前会话看不见、取消信号还可能已失效）。
        // fail-closed：认证请求必须能唯一归属到一个调用身份；存在无身份候选或跨会话/调用
        // 多个身份时直接拒绝，避免把挂起记录和裁判事实写到错误的会话。
        const candidates = input.candidates.filter((c) => c.signal?.aborted !== true)
        const first = candidates[0]

        if (first === undefined) return false
        if (candidates.some((c) => c.invocation === undefined)) return false

        const identities = new Set(candidates.map((c) => `${c.invocation!.sessionId}:${c.invocation!.callId}`))
        const owner = first.invocation
        if (owner === undefined || identities.size !== 1) return false

        const status = sandbox.status()
        const protection = { sandboxLevel: status.level, mode: status.mode, policy }
        const memoryKey = `network:${input.host}`
        // 强制层未生效且非 off 必审：auto 与会话记忆均不可绕过（与 gate 同一不变量）。
        const degraded = status.mode !== 'off' && status.level !== 'active'
        if (!degraded && sessionAllows.get(owner.sessionId)?.has(memoryKey) === true) return true
        if (!degraded && policy === 'auto') return true

        const signals = [...new Set(candidates.map((c) => c.signal).filter((s): s is AbortSignal => s !== undefined))]
        const signal = signals.length === 0 ? undefined : AbortSignal.any(signals)
        const requestId = randomBytes(16).toString('hex')
        const args = { host: input.host, port: input.port, commands: candidates.map((c) => c.command) }
        const risk = `访问白名单外的域名：${input.host}`
        const request: ApprovalRequest = {
          requestId,
          sessionId: owner.sessionId,
          callId: owner.callId,
          name: 'network',
          uiName: '网络访问',
          args,
          risk,
          step: owner.step,
          createdAt: Date.now(),
        }
        owner.record({
          step: owner.step,
          type: 'approval/requested',
          requestId,
          callId: owner.callId,
          name: 'network',
          uiName: '网络访问',
          args,
          risk,
          protection,
        })
        // 挂起前已取消：记裁决并按拒绝返回（沙箱侧转拒绝理由，不泄漏挂起卡）。
        if (signal?.aborted === true) {
          try {
            owner.record({ step: owner.step, type: 'approval/decided', requestId, callId: owner.callId, decision: 'deny', scope: 'abort' })
          } catch { /* 会话已关闭时裁决事实可缺省 */ }
          return false
        }

        owner.setWaiting?.(true)
        try {
          const decision = await new Promise<ApprovalDecision>((resolve, reject) => {
            const onAbort = (): void => {
              const entry = pendingEntries.get(requestId)
              if (entry !== undefined) settle(entry, 'deny', 'abort')
            }
            signal?.addEventListener('abort', onAbort, { once: true })
            pendingEntries.set(requestId, {
              request,
              record: owner.record,
              setWaiting: owner.setWaiting,
              resolve,
              reject,
              detach: () => signal?.removeEventListener('abort', onAbort),
            })
            emitPending()
          })
          return decision === 'allow'
        } catch {
          // AbortError（命令结束/用户停止/插件停用）：网络请求按拒绝处理。
          return false
        }
      },

      decide(requestId, decision, scope) {
        const entry = pendingEntries.get(requestId)
        if (entry === undefined) return false
        if (scope === 'session' && decision === 'allow') {
          let names = sessionAllows.get(entry.request.sessionId)
          if (names === undefined) {
            names = new Set()
            sessionAllows.set(entry.request.sessionId, names)
          }
          // 网络审批的会话记忆按域名（同域二次直通），工具审批按工具名。
          names.add(entry.request.name === 'network' ? `network:${String(entry.request.args.host)}` : entry.request.name)
        }
        settle(entry, decision, scope)
        return true
      },

      pending(sessionId) {
        const all = [...pendingEntries.values()].map((entry) => entry.request)
        return sessionId === undefined ? all : all.filter((request) => request.sessionId === sessionId)
      },

      reload(next) {
        policy = next
      },
    })

    // 插件停用：全部挂起按 deny(abort) 结算，循环不会悬空等待。
    ctx.effect(() => {
      for (const entry of [...pendingEntries.values()]) settle(entry, 'deny', 'abort')
      sessionAllows.clear()
      // 崩溃/停用后不应残留挂起提示；settle 内部已逐条广播，这里保证最终空快照落定。
      emitPending()
    })
  },
}