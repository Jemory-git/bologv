/**
 * 计划纯投影：从事件日志重建全部计划、修订历史及其跨轮状态。
 *
 * 日志是唯一事实源；循环与 UI 共用这里的投影，避免各自维护一套状态机。
 * 所有函数都只读输入事件，不访问文件系统，也不持有跨调用可变状态。
 */

import type { SessionEvent } from './types.ts'

export type PlanItemStatus = 'pending' | 'running' | 'paused' | 'done' | 'failed'

export interface PlanItemDefinition {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly dependencies: readonly string[]
}

/** 单个计划项：定义来自 created / revised，状态与结论来自后续事件。 */
export interface PlanItem extends PlanItemDefinition {
  status: PlanItemStatus
  conclusion?: string
  reason?: string
}

export type PlanCreatedEvent = Extract<SessionEvent, { type: 'plan/created' }>
export type PlanRevisedEvent = Extract<SessionEvent, { type: 'plan/revised' }>
export type PlanAbortedEvent = Extract<SessionEvent, { type: 'plan/aborted' }>

export type PlanRevisionField = 'title' | 'goal' | 'dependencies'

export interface PlanRevisionChange {
  readonly itemId: string
  readonly before: PlanItemDefinition
  readonly after: PlanItemDefinition
  readonly fields: readonly PlanRevisionField[]
}

/** 修订历史是投影产物；事件只保存新定义与失效 id，这里补齐稳定的展示快照。 */
export interface PlanRevision {
  readonly event: PlanRevisedEvent
  readonly addedItems: readonly PlanItemDefinition[]
  readonly removedItems: readonly PlanItemDefinition[]
  readonly changedItems: readonly PlanRevisionChange[]
  readonly invalidatedItems: readonly PlanItemDefinition[]
  /** 仅项顺序变化时为 true；增删项已经在各自清单里表达。 */
  readonly orderChanged: boolean
}

/** 一份计划的当前状态；created 与 revisions 共同保留完整演变历史。 */
export interface PlanState {
  readonly id: string
  readonly created: PlanCreatedEvent
  items: readonly PlanItem[]
  revisions: readonly PlanRevision[]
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
          revisions: [],
          aborted: null,
        })
        activePlanId = event.planId
        break
      }
      case 'plan/revised': {
        const plan = plans.get(event.planId)
        if (plan !== undefined) applyRevision(plan, event)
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

export function planDependenciesEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((dependency) => right.includes(dependency))
}

function applyRevision(plan: PlanState, event: PlanRevisedEvent): void {
  const previous = plan.items
  const previousById = new Map(previous.map((item) => [item.id, item]))
  const nextIds = new Set(event.items.map((item) => item.id))
  const invalidatedIds = new Set(event.invalidatedItemIds)

  const addedItems = event.items.filter((item) => !previousById.has(item.id)).map(definitionOf)
  const removedItems = previous.filter((item) => !nextIds.has(item.id)).map(definitionOf)
  const changedItems: PlanRevisionChange[] = []
  for (const after of event.items) {
    const before = previousById.get(after.id)
    if (before === undefined) continue
    const fields: PlanRevisionField[] = []
    if (before.title !== after.title) fields.push('title')
    if (before.goal !== after.goal) fields.push('goal')
    if (!planDependenciesEqual(before.dependencies, after.dependencies)) fields.push('dependencies')
    if (fields.length > 0) {
      changedItems.push({ itemId: after.id, before: definitionOf(before), after: definitionOf(after), fields })
    }
  }

  const invalidatedItems = event.items.filter((item) => invalidatedIds.has(item.id)).map(definitionOf)
  const orderChanged = addedItems.length === 0 && removedItems.length === 0
    && previous.some((item, index) => event.items[index]?.id !== item.id)
  plan.items = event.items.map((item) => {
    const before = previousById.get(item.id)
    if (before === undefined || invalidatedIds.has(item.id)) return { ...item, status: 'pending' }
    return {
      ...item,
      status: before.status,
      ...(before.conclusion !== undefined ? { conclusion: before.conclusion } : {}),
      ...(before.reason !== undefined ? { reason: before.reason } : {}),
    }
  })
  plan.revisions = [...plan.revisions, {
    event,
    addedItems,
    removedItems,
    changedItems,
    invalidatedItems,
    orderChanged,
  }]
}

function definitionOf(item: PlanItemDefinition): PlanItemDefinition {
  return { id: item.id, title: item.title, goal: item.goal, dependencies: [...item.dependencies] }
}

function findItem(plans: ReadonlyMap<string, PlanState>, planId: string, itemId: string): PlanItem | undefined {
  return plans.get(planId)?.items.find((item) => item.id === itemId)
}
