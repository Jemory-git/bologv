/**
 * 检查点策略：什么时候必须保证事件已落盘。
 *
 * 存储不知道什么是安全点，策略不知道怎么写文件——两者各自独立可替换。
 * 每次调用都作用于「调用方显式给出的会话」，不依赖 sessionManager.active：
 * 并发运行时，按 active 取会话会把 A 的检查点落到 B 上。
 * 无积压时不写盘、不广播，避免订阅者收到虚假的「刚落盘」通知。
 */

import type { PluginObject } from '@pkg/cordis'
import { CHECKPOINT_SERVICE_NAME, type CheckpointService } from './types.ts'

export const checkpointPlugin: PluginObject = {
  name: 'checkpoint',
  apply(ctx) {
    ctx.provide<CheckpointService>(CHECKPOINT_SERVICE_NAME, {
      async commit(session, reason) {
        const wrote = await session.flush()
        if (wrote) ctx.emit('checkpoint/flushed', reason)
      },
    })
  },
}
