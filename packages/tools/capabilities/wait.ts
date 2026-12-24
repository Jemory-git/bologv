/**
 * 审批等待状态与可暂停计时器。
 *
 * 网络审批发生在命令执行过程中：审批挂起期间命令超时不应继续消耗。
 * 循环为每次工具调用创建一个等待计数器，approval 的 setWaiting(true/false) 驱动它；
 * 命令执行器订阅它，在挂起时暂停计时器、结算时按剩余时间恢复。
 */

import type { ApprovalWaitState } from '../types.ts'

export interface ApprovalWaitController {
  /** 供工具读取/订阅的状态。 */
  readonly state: ApprovalWaitState
  /** approval 侧上报一次挂起/结算；同一调用可能有多个并发审批。 */
  setWaiting(waiting: boolean): void
}

export function createApprovalWait(): ApprovalWaitController {
  let count = 0
  const listeners = new Set<(waiting: boolean) => void>()

  const state: ApprovalWaitState = {
    isWaiting: () => count > 0,
    subscribe(listener) {
      listeners.add(listener)
      listener(count > 0)
      return () => {
        listeners.delete(listener)
      }
    },
  }

  return {
    state,
    setWaiting(waiting) {
      const before = count > 0
      count = Math.max(0, count + (waiting ? 1 : -1))
      const after = count > 0
      if (before === after) return
      for (const listener of [...listeners]) listener(after)
    },
  }
}

export interface PausableTimer {
  pause(): void
  resume(): void
  stop(): void
}

/** 按「有效运行时间」计时的单次定时器：暂停期间不计入超时，停止后不可恢复。 */
export function createPausableTimer(
  ms: number,
  onTimeout: () => void,
  options?: { unref?: boolean },
): PausableTimer {
  let remaining = ms
  let startedAt = Date.now()
  let handle: NodeJS.Timeout | undefined
  let paused = false
  let stopped = false

  const arm = (): void => {
    startedAt = Date.now()
    handle = setTimeout(() => {
      handle = undefined
      stopped = true
      onTimeout()
    }, Math.max(0, remaining))
    if (options?.unref === true) handle.unref()
  }

  const pause = (): void => {
    if (paused || stopped) return
    paused = true
    remaining -= Date.now() - startedAt
    clearTimeout(handle)
    handle = undefined
  }

  const resume = (): void => {
    if (!paused || stopped) return
    paused = false
    arm()
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    clearTimeout(handle)
    handle = undefined
  }

  arm()

  return { pause, resume, stop }
}
