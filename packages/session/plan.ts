/**
 * 计划纯投影：从事件日志重建全部计划及其跨轮状态。
 *
 * 日志是唯一事实源；循环与 UI 共用这里的投影，避免各自维护一套状态机。
 * 所有函数都只读输入事件，不访问文件系统，也不持有跨调用可变状态。
 */

import type { SessionEvent } from './types.ts'

export type PlanItemStatus = 'pending' | 'running' | 'paused' | 'done' | 'failed'

/** 单个计划项：静态定义来自 plan/created，状态与结论来自后续事件。 */
export interface PlanItem {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly dependencies: readonly string[]
  status: PlanItemStatus
  conclusion?: string
  reason?: string
}

export type PlanCreatedEvent = Extract<SessionEvent, { type: 'plan/created' }>
export type PlanAbortedEvent = Extract<SessionEvent, { type: 'plan/aborted' }>

/** 一份计划的当前状态；created 保留创建事实，供 UI 读取轮次与思考摘要。 */
export interface PlanState {
  readonly id: string
  readonly created: PlanCreatedEvent
  readonly items: readonly PlanItem[]
  aborted: PlanAbortedEvent | null
}

/** 全会话计划投影：plans 按创建顺序排列，activePlanId 指向最近创建的计划。 */
export interface PlansProjection {
  readonly plans: readonly PlanState[]
  readonly activePlanId: string | null
}

/** 重放全部计划事件；同一 planId 的 created 会重新开始该计划。 */
export function projectPlans(events: readonly SessionEvent[]): PlansProjection {
  const plans = new Map<string, PlanState>()
  let activePlanId: string | null = null

  for (const event of events) {
    switch (event.type) {
      case 'plan/created': {
        plans.set(event.planId, {
          id: event.planId,
          created: event,
          items: event.items.map((item) => ({ ...item, status: 'pending' })),
          aborted: null,
        })
        activePlanId = event.planId
        break
      }
      case 'plan/item-started': {
        const item = findItem(plans, event.planId, event.itemId)
        if (item?.status === 'pending') item.status = 'running'
        break
      }
      case 'plan/item-paused': {
        const item = findItem(plans, event.planId, event.itemId)
        if (item?.status === 'running') item.status = 'paused'
        break
      }
      case 'plan/item-resumed': {
        const item = findItem(plans, event.planId, event.itemId)
        if (item?.status === 'paused') item.status = 'running'
        break
      }
      case 'plan/item-finished': {
        const item = findItem(plans, event.planId, event.itemId)
        if (item?.status !== 'running') break
        item.status = event.status
        if (event.conclusion !== undefined) item.conclusion = event.conclusion
        if (event.reason !== undefined) item.reason = event.reason
        break
      }
      case 'plan/aborted': {
        const plan = plans.get(event.planId)
        if (plan !== undefined) plan.aborted = event
        break
      }
    }
  }

  return { plans: [...plans.values()], activePlanId }
}

/** 重放指定计划；缺省取最近创建的计划。没有任何计划时返回 null。 */
export function replayPlan(events: readonly SessionEvent[], planId?: string): PlanState | null {
  const projection = projectPlans(events)
  const id = planId ?? projection.activePlanId
  return id === null ? null : projection.plans.find((plan) => plan.id === id) ?? null
}

function findItem(plans: ReadonlyMap<string, PlanState>, planId: string, itemId: string): PlanItem | undefined {
  return plans.get(planId)?.items.find((item) => item.id === itemId)
}
