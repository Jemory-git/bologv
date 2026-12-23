/**
 * 工具调用的挂起审批判定：投影视图 + 主进程挂起清单快照 → 待裁决 / 已失效审批。
 *
 * 待裁决卡在轮级（AssistantTurn）展示，不随过程块折叠；
 * 调用行用同一判定渲染等待状态与失效提示。
 */

import type { ApprovalView, ToolCallPair } from '../projection.ts'

/** 挂起待裁决的审批：无裁决、调用无结果，且仍在主进程 pending 清单里（刷新后据此判活）。 */
export function pendingApprovalsOf(
  pair: ToolCallPair,
  ready: boolean,
  pendingIds: ReadonlySet<string>,
): ApprovalView[] {
  if (pair.result !== undefined) return []
  return pair.approvals.filter(
    (approval) => approval.decision === undefined && (!ready || pendingIds.has(approval.requestId)),
  )
}

/** 历史里停在 requested 但主进程已无挂起项的请求：不再显示可点按钮。 */
export function staleApprovalsOf(
  pair: ToolCallPair,
  ready: boolean,
  pendingIds: ReadonlySet<string>,
): ApprovalView[] {
  if (pair.result !== undefined || !ready) return []
  return pair.approvals.filter(
    (approval) => approval.decision === undefined && !pendingIds.has(approval.requestId),
  )
}
