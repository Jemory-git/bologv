/**
 * 移交链投影：纯函数，只依赖事件类型，不碰文件系统。
 *
 * 放在独立文件而不是 facts.ts：facts 负责读盘推导摘要（依赖 node:fs），
 * 而 UI 也要算移交链，不能把 node 模块带进渲染进程的模块图。
 */

import type { SessionEvent } from './types.ts'

/**
 * 一次移交：交出方 → 接手方，发生在接手方所在轮的开头。
 *
 * seq 用于把后续消息归属到具体 agent（某事件之前最后一条 hop 的 to），
 * turn 用于界面定位分隔条；reason 只给界面，不进模型历史。
 */
export interface HandoffHop {
  from: string
  to: string
  turn: number
  seq: number
  reason?: string
}

/**
 * 移交链：按事件顺序展开的全部移交。
 * 起点不进链（起点是 meta.agentId）；纯投影，不持状态、不落存储——
 * 会话只有事件日志这一份事实源。
 */
export function handoffChain(events: readonly SessionEvent[]): HandoffHop[] {
  const hops: HandoffHop[] = []
  for (const event of events) {
    if (event.type !== 'agent/handoff') continue
    hops.push({
      from: event.from,
      to: event.to,
      turn: event.turn,
      seq: event.seq,
      ...(event.reason !== undefined ? { reason: event.reason } : {}),
    })
  }
  return hops
}
