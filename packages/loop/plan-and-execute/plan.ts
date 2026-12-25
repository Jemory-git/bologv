/** PAE 计划进度：完整定义与状态迁移由 @pkg/session 的事件投影负责。 */

import type { PlanState } from '@pkg/session'

export type { PlanItem, PlanState } from '@pkg/session'

/** 统计进度：已完成数（done）/ 总数。失败不计入完成。 */
export function countProgress(state: PlanState): { done: number; total: number } {
  const done = state.items.filter((item) => item.status === 'done').length
  return { done, total: state.items.length }
}
