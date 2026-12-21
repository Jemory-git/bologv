/**
 * 审批裁决与挂起查询。
 *
 * 审批请求经会话事件（approval/requested）推到 UI，卡片由投影渲染；
 * 挂起清单由全局 approval store 经 IPC 推送同步，启动/刷新时用 GET /pending 补齐。
 * 裁决走 POST；请求已结算/不存在时服务端返回 409，调用方据此从挂起清单剔除。
 */

import { http } from './fetch.ts'
import type {
  ApprovalDecideRequest,
  ApprovalDecideResponse,
  ApprovalPendingResponse,
} from '../../shared/contracts/dto.ts'

export function decideApproval(
  requestId: string,
  decision: ApprovalDecideRequest['decision'],
  scope: ApprovalDecideRequest['scope'],
) {
  return http.post<ApprovalDecideResponse>(
    `/api/approval/${encodeURIComponent(requestId)}/decide`,
    { decision, scope },
  )
}

/** 挂起中的请求；给定 sessionId 时只查该会话（刷新后判活旧卡片用）。 */
export function getPendingApprovals(sessionId?: string) {
  return http.get<ApprovalPendingResponse>(
    '/api/approval/pending',
    sessionId === undefined ? undefined : { sessionId },
  )
}