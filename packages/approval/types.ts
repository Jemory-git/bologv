/**
 * 审批域契约：窄审批服务 + 裁决词汇。
 *
 * 定位：沙箱管边界（OS 强制层），审批管意图（语义危险项）。
 * 沙箱就绪时普通命令零打扰；只有危险操作、降级态与用户显式策略才触发审批。
 *
 * 审批事实走会话日志（approval/requested / approval/decided，定义在 session 域），
 * UI 由事件投影渲染内联卡片；挂起清单另经 approval/pending 事件全量广播给全局提示，
 * 刷新后经 GET /pending 补齐。裁决经 HTTP POST 到达 decide，服务持有挂起的 Promise，
 * 循环在工具调用处 await gate。「本会话总是允许」按 sessionId+工具名记忆，仅内存、不落盘。
 */

import type { NetworkAskCandidate, SandboxSettings } from '@pkg/sandbox/types.ts'
import type { ProtectionSnapshot, SessionPayload } from '@pkg/session/types.ts'

/** 用户对一次审批请求的裁决。 */
export type ApprovalDecision = 'allow' | 'deny'

/** 裁决范围：once 只影响本次调用；session 在本会话内按工具名记忆。 */
export type ApprovalScope = 'once' | 'session'

/**
 * 审批策略：ask-dangerous 危险项送审（默认）；auto 自动放行（降级态不可绕过）。
 * 词汇单一来源是沙箱设置形状（sandbox.json），这里派生消费，避免两处声明漂移。
 */
export type ApprovalPolicy = NonNullable<SandboxSettings['approvalPolicy']>

/** 一条挂起的审批请求（HTTP 查询与 UI 刷新恢复用）。 */
export interface ApprovalRequest {
  requestId: string
  sessionId: string
  callId: string
  name: string
  uiName: string
  args: Record<string, unknown>
  /** 分类器给出的风险短语（中文，审批卡展示）。 */
  risk: string
  step: number
  createdAt: number
}

/** 循环调用 gate 的输入：调用身份 + 事件写入口 + 取消信号 + 运行态回调。 */
export interface ApprovalGateInput {
  sessionId: string
  callId: string
  name: string
  uiName: string
  args: Record<string, unknown>
  step: number
  /** 本轮事件的唯一写入口（循环持有）；审批事实经它落会话日志。 */
  record: (payload: SessionPayload) => void
  /** 本轮取消信号：用户停止时挂起请求按 deny 结算并 reject，走既有中止路径。 */
  signal?: AbortSignal
  /** 运行态回调：挂起待审批时 true、结算时 false；循环据此更新 awaiting 徽标。 */
  setWaiting?: (waiting: boolean) => void
}

/**
 * 门裁决结果：decision 之外，protection 是「分类器判为危险」时的保护快照
 * （放行/送审时刻的等级、档位与策略），由循环附到 tool/result 供事后追溯。
 * 非危险调用直通，无快照（undefined）。
 */
export interface ApprovalGateResult {
  decision: ApprovalDecision
  protection?: ProtectionSnapshot
}

/** 审批服务：gate 是循环的唯一入口；decide / pending 供 HTTP 路由消费。 */
export interface ApprovalService {
  /**
   * 允许返回 allow 继续执行；拒绝返回 deny（循环回灌失败结果，不执行工具）；
   * 用户取消时 reject（信号 reason），由循环按既有 run/aborted 路径收尾。
   */
  gate(input: ApprovalGateInput): Promise<ApprovalGateResult>
  /**
   * 陌生域网络裁决（命令执行中经沙箱 askCallback 到达，不走 gate）：
   * 先剔除已取消（信号 aborted）的候选；仅当剩余候选都属于同一调用身份
   * （sessionId+callId）且无无身份候选时才建卡挂起，否则 fail-closed 返回 false；
   * 候选信号 abort 时按 deny 结算并 reject（AbortError），沙箱侧转拒绝。
   */
  gateNetwork(input: { host: string; port?: number; candidates: NetworkAskCandidate[] }): Promise<boolean>
  /** 结算一条挂起请求；请求不存在或已结算返回 false。scope=session 且 allow 时记忆到会话。 */
  decide(requestId: string, decision: ApprovalDecision, scope: ApprovalScope): boolean
  /** 挂起中的请求清单；给定 sessionId 时只返回该会话的。 */
  pending(sessionId?: string): ApprovalRequest[]
  /** 热更新策略（设置 PUT 后调用）；不影响已挂起的请求。 */
  reload(policy: ApprovalPolicy): void
}

export const APPROVAL_SERVICE_NAME = 'approval'

/** 审批域事件：挂起清单全量快照（主进程广播给 UI 全局提示；与后端 pending() 同源）。 */
export interface ApprovalEvents {
  'approval/pending': ApprovalRequest[]
}

/** 拒绝时回灌模型的失败文案：明确拒绝 + 引导调整，不是可重试的瞬时错误。 */
export const APPROVAL_DENIED_NOTICE = '用户已拒绝执行该操作。请调整方案或征询用户意见，不要原样重试。'