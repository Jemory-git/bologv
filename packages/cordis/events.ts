/**
 * EventBus —— 进程内的发布/订阅。
 *
 * 简化版只保留两个能力：on 注册、emit 广播。监听器复制后遍历，
 * 允许回调里卸载自己。不支持全局事件、不支持 intercept。
 */

import type { Disposer, Listener, PluginState } from './types.ts'

/**
 * 内核事件契约：事件名 → payload。
 *
 * 只放内核自己发射的事件；领域事件由各域声明（如 session 的 SessionEvents），
 * 应用层用交叉类型聚合后传给 createRoot<AppEvents>()。
 * 集中的是类型而非字符串常量：声明即约束 on/emit，未声明的事件名直接编译报错，
 * 顺带让「哪些事件存在、payload 是什么、有没有消费者」成为一张可审计的表。
 */
export interface CordisEvents {
  /**
   * 插件生命周期状态变化；同一状态不重复发。
   *
   * pending 带 inject，便于排查「在等谁」；failed 带 error，便于定位失败原因。
   */
  'plugin/state': {
    name: string
    state: PluginState
    /** pending：声明等待的服务名。 */
    inject?: string[]
    /** failed：等待依赖或 apply 抛出的原因。 */
    error?: unknown
  }
}

export class EventBus {
  /** 事件名 → 监听器集合；全局共享，所有 Context 共用同一张表。 */
  readonly #listeners: Map<string, Set<Listener>>

  constructor(listeners?: Map<string, Set<Listener>>) {
    this.#listeners = listeners ?? new Map()
  }

  /** 注册监听器；返回 disposer，卸载时调用。 */
  on(event: string, listener: Listener): Disposer {
    let set = this.#listeners.get(event)
    if (set === undefined) {
      set = new Set()
      this.#listeners.set(event, set)
    }
    set.add(listener)
    return () => { set!.delete(listener) }
  }

  /** 广播事件；复制一份监听器再遍历，允许回调里卸载自己。 */
  emit(event: string, payload?: unknown): void {
    const set = this.#listeners.get(event)
    if (set === undefined) return
    for (const listener of [...set]) {
      try {
        listener(payload)
      } catch (error) {
        // 一个监听器抛错不能中断广播；内核无 logger，先落 console。
        console.error(`[cordis] listener for "${event}" threw:`, error)
      }
    }
  }
}
