/**
 * 计划状态机：纯函数，从事件日志重放计划状态，不持有内存可变对象。
 *
 * 为什么纯函数：事件溯源架构要求「唯一事实源是日志」。每次需要当前计划状态时
 * 都从 events() 重放一遍，而不是维护一个与日志可能脱节的内存投影。
 * 这和 ReAct 的 projectDiscovered 同范式——后者也是每次从 events 重新算。
 *
 * 代价：O(n) 遍历。但 events() 返回的是已在内存里的数组（append 时就存了），
 * 不是每次都读磁盘；PAE 每步模型请求前重放一次，计划项数通常 <10，成本可忽略。
 */

import type { SessionEvent } from '@pkg/session'

/** 单个计划项的静态定义（来自 plan/created 事件）。 */
export interface PlanItem {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly dependencies: readonly string[]
  status: 'pending' | 'running' | 'done' | 'failed'
}

/** 一次重放的结果：整个计划 + 是否已被 abort。 */
export interface PlanState {
  readonly items: readonly PlanItem[]
  /** 最后一条 plan/aborted 事件的 seq；null 表示未中止。 */
  readonly abortedSeq: number | null
}

/**
 * 从事件日志重放计划状态。
 * 没有任何 plan/* 事件时返回 null（规划尚未发生）。
 *
 * 全量快照语义：plan/created 每次覆盖 items 数组，幂等；
 * 状态迁移（started → running / finished → done|failed）在快照之上叠加。
 */
export function replayPlan(events: readonly SessionEvent[]): PlanState | null {
  let items: PlanItem[] = []
  let abortedSeq: number | null = null

  for (const event of events) {
    switch (event.type) {
      case 'plan/created':
        items = event.items.map((it) => ({
          id: it.id,
          title: it.title,
          goal: it.goal,
          dependencies: it.dependencies,
          status: 'pending' as const,
        }))
        abortedSeq = null
        break
      case 'plan/item-started': {
        const item = items.find((it) => it.id === event.itemId)
        if (item && item.status === 'pending') item.status = 'running'
        break
      }
      case 'plan/item-finished': {
        const item = items.find((it) => it.id === event.itemId)
        if (item && item.status === 'running') item.status = event.status
        break
      }
      case 'plan/aborted':
        abortedSeq = event.seq
        break
    }
  }

  return items.length > 0 ? { items, abortedSeq } : null
}

/**
 * 计算可执行的项（所有依赖已完成且自身 pending）。
 * 串行版本一次只执行一项，返回值是数组但上层只取第一个（首个 ready 即线性顺序）。
 * 留数组是为了并行演进时同一套函数不用改。
 */
export function computeReady(state: PlanState): PlanItem[] {
  return state.items.filter((item) => {
    if (item.status !== 'pending') return false
    return item.dependencies.every((depId) => {
      const dep = state.items.find((it) => it.id === depId)
      return dep?.status === 'done'
    })
  })
}

/** 阻塞成因：有 pending 项却无 ready 项时，区分「前置失败」与「真死锁」。 */
export type PlanBlockCause = 'dependency-failed' | 'deadlock'

/**
 * 阻塞检测：有 pending 项但没有任何 ready 项时返回成因，否则返回 null。
 * - 'dependency-failed'：某 pending 项的前置已 failed，依赖它的后续项无法执行（串行计划的常见情形）；
 * - 'deadlock'：无 failed 前置却仍无项可启动（循环依赖或悬空引用）。
 */
export function planBlockCause(state: PlanState): PlanBlockCause | null {
  const pending = state.items.filter((it) => it.status === 'pending')
  if (pending.length === 0 || computeReady(state).length > 0) return null
  const blockedByFailure = pending.some((item) =>
    item.dependencies.some((depId) => state.items.find((it) => it.id === depId)?.status === 'failed'),
  )
  return blockedByFailure ? 'dependency-failed' : 'deadlock'
}

/** 统计进度：已完成数（done）/ 总数。失败不计入完成。 */
export function countProgress(state: PlanState): { done: number; total: number } {
  const done = state.items.filter((it) => it.status === 'done').length
  return { done, total: state.items.length }
}

/**
 * 取某 item 的结论文本。
 *
 * 结论是显式事实：done 项收尾时，loop 把模型的纯文本写进了 plan/item-finished.conclusion。
 * 这里只做一件事——找到该 item 的 item-finished 事件并读它，不再扫描区间内的 assistant/message
 * 来推断（推断是位置敏感的：区间末尾任何非结论文本都会被误当成结论）。
 *
 * 必须带上 turn：计划项 id 每轮都从 item-1 重新编号，只按 id 查会读到上一轮同名项的结论。
 *
 * 返回 undefined：item 未结束、或结束时没有结论文本（如 failed 项）。
 */
export function getItemConclusion(events: readonly SessionEvent[], turn: number, itemId: string): string | undefined {
  for (const event of events) {
    if (event.turn !== turn) continue
    if (event.type === 'plan/item-finished' && event.itemId === itemId) {
      return event.conclusion
    }
  }
  return undefined
}
