/**
 * Scope —— 单个 ctx 的 effect 栈。
 *
 * 官方 cordis 的 Fiber 由「Context + Scope」共同承担；这里 Scope 只负责后者。
 * 每个插件 ctx 在自己的 Scope 里注册 effect，卸载时逆序回收。
 * Context.child() 会给每个子 context 创建一个全新的 Scope 实例，
 * 共享父 context 的 serviceContainer / eventBus。
 */

import type { Disposer } from './types.ts'

export class Scope {
  /** 登记的清理动作；逆序执行。 */
  #disposers: Disposer[] = []
  /** 是否已卸载；dispose() 后为 true，再调是幂等 no-op。 */
  #isDisposed = false

  get isDisposed(): boolean {
    return this.#isDisposed
  }

  /** 登记一个清理动作；同时返回它，便于手动卸载。 */
  effect(disposer: Disposer): Disposer {
    if (this.#isDisposed) disposer()
    else this.#disposers.push(disposer)
    return disposer
  }

  /** 摘除一个已登记的清理动作（不执行它）；不存在则 no-op。 */
  remove(disposer: Disposer): void {
    const index = this.#disposers.indexOf(disposer)
    if (index !== -1) this.#disposers.splice(index, 1)
  }

  /**
   * 逆序回收全部 effect。幂等——官方 cordis Fiber.dispose() 保证：
   * 第一次真卸载，再调是 no-op 不抛错。UI 启停按钮可能被重复点。
   *
   * disposer 允许异步：会话 flush、写流结束等清理动作需要 await 才能保证
   * 数据落盘，因此 dispose 逆序串行 await 每个 disposer——任一失败不中断
   * 其余清理，全部跑完后聚合抛错，让调用方知道回收有异常。
   */
  async dispose(): Promise<void> {
    if (this.#isDisposed) return
    this.#isDisposed = true
    const disposers = this.#disposers.reverse()
    this.#disposers = []
    const errors: unknown[] = []
    for (const disposer of disposers) {
      try {
        await disposer()
      } catch (error) {
        errors.push(error)
      }
    }
    // 保证全部 disposer 都跑完；失败聚合抛出，让调用方知道回收有异常。
    if (errors.length > 0) {
      throw new AggregateError(errors, 'scope dispose: one or more disposers failed')
    }
  }
}
