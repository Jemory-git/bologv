/** PAE 调度规则：在通用计划投影之上计算可执行项、阻塞原因与进度。 */

import type { PlanItem, PlanState } from '@pkg/session'

export type { PlanItem, PlanState } from '@pkg/session'

/** 计算可执行项：自身 pending，且所有依赖均已完成。 */
export function computeReady(state: PlanState): PlanItem[] {
  return state.items.filter((item) => {
    if (item.status !== 'pending') return false
    return item.dependencies.every((depId) => {
      const dep = state.items.find((candidate) => candidate.id === depId)
      return dep?.status === 'done'
    })
  })
}

/** 阻塞成因：有 pending 项却无 ready 项时，区分「前置失败」与「真死锁」。 */
export type PlanBlockCause = 'dependency-failed' | 'deadlock'

/** 有 pending 项但没有任何 ready 项时返回成因，否则返回 null。 */
export function planBlockCause(state: PlanState): PlanBlockCause | null {
  const pending = state.items.filter((item) => item.status === 'pending')
  if (pending.length === 0 || computeReady(state).length > 0) return null
  const blockedByFailure = pending.some((item) =>
    item.dependencies.some((depId) => state.items.find((candidate) => candidate.id === depId)?.status === 'failed'),
  )
  return blockedByFailure ? 'dependency-failed' : 'deadlock'
}

/** 统计进度：已完成数（done）/ 总数。失败不计入完成。 */
export function countProgress(state: PlanState): { done: number; total: number } {
  const done = state.items.filter((item) => item.status === 'done').length
  return { done, total: state.items.length }
}
