/**
 * 会话域对外事件契约：事件名 → payload。
 *
 * 发射方分别是 sessionManager（事件产生时）与 checkpointPlugin（落盘完成时）。
 * 应用层把它与 CordisEvents 交叉后传给 createRoot()，监听方即可免去 payload 强转。
 */

import type { CheckpointReason, SessionEvent } from './types.ts'

export interface SessionEvents {
  /** 会话产生一条事件（消息、工具调用、工具结果等）。 */
  'session/event': SessionEvent
  /** 一次检查点确实写盘；无积压时不发射，避免虚假的「刚落盘」通知。 */
  'checkpoint/flushed': CheckpointReason
}
