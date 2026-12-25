/** PAE 计划定义校验、局部失效传播与进度统计。 */

import { planDependenciesEqual } from '@pkg/session'

import type { PlanItemDefinition, PlanState } from '@pkg/session'

export type { PlanItem, PlanState } from '@pkg/session'

/** 校验模型提交的计划定义，并拒绝未知依赖、重复 id 与循环依赖。 */
export function parsePlanItems(value: unknown): PlanItemDefinition[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('items 必须是非空数组。')
  const items = value.map((raw, index): PlanItemDefinition => {
    if (typeof raw !== 'object' || raw === null) throw new Error(`items[${index}] 必须是对象。`)
    const item = raw as Record<string, unknown>
    if (!Array.isArray(item.dependencies) || item.dependencies.some((dependency) => typeof dependency !== 'string')) {
      throw new Error(`items[${index}].dependencies 必须是字符串数组。`)
    }
    const dependencies = item.dependencies.map((dependency) => requiredString(dependency, `items[${index}].dependencies`))
    if (new Set(dependencies).size !== dependencies.length) {
      throw new Error(`items[${index}].dependencies 不能包含重复项。`)
    }
    return {
      id: requiredString(item.id, `items[${index}].id`),
      title: requiredString(item.title, `items[${index}].title`),
      goal: requiredString(item.goal, `items[${index}].goal`),
      dependencies,
    }
  })

  const ids = new Set<string>()
  for (const item of items) {
    if (ids.has(item.id)) throw new Error(`计划项 id 重复：${item.id}。`)
    ids.add(item.id)
  }
  for (const item of items) {
    const unknown = item.dependencies.filter((dependency) => !ids.has(dependency))
    if (unknown.length > 0) throw new Error(`计划项 ${item.id} 引用了不存在的依赖：${unknown.join('、')}。`)
  }
  assertAcyclic(items)
  return items
}

/** goal 或依赖变化的节点及其旧图、新图下游全部失效；独立 done 分支保持原状态。 */
export function collectInvalidatedItemIds(
  previous: readonly PlanItemDefinition[],
  next: readonly PlanItemDefinition[],
): string[] {
  const previousById = new Map(previous.map((item) => [item.id, item]))
  const affected = new Set<string>()
  for (const item of next) {
    const before = previousById.get(item.id)
    if (before !== undefined && (before.goal !== item.goal || !planDependenciesEqual(before.dependencies, item.dependencies))) {
      affected.add(item.id)
    }
  }

  // 同时沿旧依赖与新依赖传播：修订若删除一条边，旧下游的成果同样可能基于失效节点。
  const dependents = new Map<string, Set<string>>()
  for (const items of [previous, next]) {
    for (const item of items) {
      for (const dependency of item.dependencies) {
        const children = dependents.get(dependency) ?? new Set<string>()
        children.add(item.id)
        dependents.set(dependency, children)
      }
    }
  }

  const queue = [...affected]
  while (queue.length > 0) {
    const itemId = queue.shift()!
    for (const dependent of dependents.get(itemId) ?? []) {
      if (affected.has(dependent)) continue
      affected.add(dependent)
      queue.push(dependent)
    }
  }
  return next.filter((item) => affected.has(item.id)).map((item) => item.id)
}

export function planItemsEqual(
  left: readonly PlanItemDefinition[],
  right: readonly PlanItemDefinition[],
): boolean {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index]
    return other !== undefined
      && item.id === other.id
      && item.title === other.title
      && item.goal === other.goal
      && planDependenciesEqual(item.dependencies, other.dependencies)
  })
}

/** 统计进度：已完成数（done）/ 总数。失败不计入完成。 */
export function countProgress(state: PlanState): { done: number; total: number } {
  const done = state.items.filter((item) => item.status === 'done').length
  return { done, total: state.items.length }
}

function assertAcyclic(items: readonly PlanItemDefinition[]): void {
  const unresolved = new Set(items.map((item) => item.id))
  while (unresolved.size > 0) {
    let progressed = false
    for (const item of items) {
      if (!unresolved.has(item.id)) continue
      if (!item.dependencies.every((dependency) => !unresolved.has(dependency))) continue
      unresolved.delete(item.id)
      progressed = true
    }
    if (!progressed) throw new Error(`计划依赖存在循环，涉及：${[...unresolved].join('、')}。`)
  }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} 必须是非空字符串。`)
  return value.trim()
}
