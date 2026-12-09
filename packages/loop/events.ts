/**
 * 循环域对外事件契约：运行态广播。
 *
 * 与 SessionEvents 分开：那边是落盘的会话事实，这里是只在内存里流动的瞬时状态。
 * 应用层把三者交叉后传给 createRoot()，监听方不必强转 payload。
 */

import type { RunStatus } from './types.ts'

export interface RunEvents {
  /** 一次运行的状态快照；phase 为 idle 表示本轮已收尾。 */
  'run/status': RunStatus
}
