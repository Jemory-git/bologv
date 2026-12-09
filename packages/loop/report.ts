/**
 * 工具 report 的通道包装：节流 + 收尾清理。
 *
 * 工具按自己的节奏上报即可（下载可以每个 chunk 一次），这里合并成固定频率；
 * 被节流压掉的状态用 trailing 定时器补发，阶段切换不会因为节流而丢失。
 * 工具调用结束必须 dispose()：否则尾巴定时器可能在本轮结束后还广播过期状态。
 */

import type { ToolReport } from '@pkg/tools/types.ts'

const REPORT_INTERVAL_MS = 150

export interface ToolReporter {
  report(status: ToolReport): void
  /** 丢弃未发出的尾巴并停表；工具调用结束时调用。 */
  dispose(): void
}

export function createToolReporter(emit: (status: ToolReport) => void): ToolReporter {
  let lastEmit = 0
  let pending: ToolReport | undefined
  let timer: NodeJS.Timeout | undefined

  const flush = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (pending === undefined) return
    const status = pending
    pending = undefined
    lastEmit = Date.now()
    emit(status)
  }

  return {
    report(status: ToolReport): void {
      pending = status
      const elapsed = Date.now() - lastEmit
      if (elapsed >= REPORT_INTERVAL_MS) {
        flush()
        return
      }
      // 已有补发定时器时保留最早那次，避免连续上报把尾巴越推越晚。
      timer ??= setTimeout(flush, REPORT_INTERVAL_MS - elapsed)
    },

    dispose(): void {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      pending = undefined
    },
  }
}
