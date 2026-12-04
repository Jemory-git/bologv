/**
 * ServiceContainer —— 服务容器：provide / get / require / wait + 依赖索引。
 *
 * 全局共享，所有 Context 共用同一张 services 表、waiters 表与 dependents 索引。
 * provide() 返回的 disposer 负责两件事：把服务从表里删掉、停用声明依赖它的 ctx；
 * 由调用方（Context）再用 Scope.effect() 登记到自己的栈里，实现卸载时逆序回收。
 *
 * wait() 带超时：依赖永不就绪时 reject 并点名缺失服务，而不是永久挂起。
 * close() 经 rejectAllWaiters() 解除所有挂起的等待。
 *
 * track() / untrack() 维护「服务 → 依赖方」索引：服务撤下时逐个 dispose 依赖方，
 * 避免它们握着已失效的实例继续运行。这是官方 Cordis「依赖变化自动停用」的最小实现。
 */

import type { Disposer } from './types.ts'

/** 一个等待某服务就绪的 waiter：resolve/reject + 超时定时器。 */
interface Waiter {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * 服务依赖方：声明过 inject 的插件 ctx（Context 结构上满足这个接口）。
 * 容器只要求「能报名字、能被停用」，不反向依赖 Context 类型，避免循环导入。
 */
export interface ServiceDependent {
  /** ctx 名；仅用于聚合错误信息。 */
  readonly name: string
  /** 停用该依赖方；由容器在服务撤下时调用。 */
  dispose(): Promise<void>
}

/** 依赖等待的默认超时；超时即 reject，避免 inject 写错时 boot 静默挂死。 */
const DEFAULT_WAIT_TIMEOUT_MS = 30_000

export class ServiceContainer {
  /** 服务名 → 实例；全局共享。 */
  readonly #services: Map<string, unknown>
  /** 等某个服务就绪的 waiter 集合；provide() 成功后自动解掉。 */
  readonly #waiters: Map<string, Set<Waiter>>
  /** 服务名 → 声明依赖它的 ctx；服务撤下时逐个停用。 */
  readonly #dependents: Map<string, Set<ServiceDependent>>
  readonly #waitTimeoutMs: number

  constructor(
    services?: Map<string, unknown>,
    waiters?: Map<string, Set<Waiter>>,
    waitTimeoutMs: number = DEFAULT_WAIT_TIMEOUT_MS,
  ) {
    this.#services = services ?? new Map()
    this.#waiters = waiters ?? new Map()
    this.#dependents = new Map()
    this.#waitTimeoutMs = waitTimeoutMs
  }

  get<T>(name: string): T | undefined {
    return this.#services.get(name) as T | undefined
  }

  require<T>(name: string): T {
    const value = this.get<T>(name)
    if (value === undefined) throw new Error(`service "${name}" is not available`)
    return value
  }

  /**
   * 提供一项能力；同名重复提供直接报错，避免静默覆盖。
   * 返回的 disposer 先摘除服务，再停用声明依赖它的 ctx——
   * 依赖方不能握着已不在表里的实例继续运行。
   */
  provide<T>(name: string, value: T): Disposer {
    if (this.#services.has(name)) throw new Error(`service "${name}" already provided`)
    this.#services.set(name, value)
    this.#flushWaiters(name)
    return async () => {
      // 身份守卫：只删本次提供的值，避免误删同名重新 provide 的后来者。
      if (this.#services.get(name) !== value) return
      this.#services.delete(name)
      await this.#disposeDependents(name)
    }
  }

  /** 等待这些服务全部可用；服务先提供还是先声明都无所谓。超时即 reject。 */
  async wait(names: string[]): Promise<void> {
    const missing = names.filter((name) => !this.#services.has(name))
    if (missing.length === 0) return
    const entries: Array<{ name: string; waiter: Waiter }> = []
    const promises = missing.map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const waiter: Waiter = {
            resolve,
            reject,
            timer: setTimeout(() => {
              this.#removeWaiter(name, waiter)
              reject(new Error(`timeout waiting for service "${name}" (${this.#waitTimeoutMs}ms)`))
            }, this.#waitTimeoutMs),
          }
          const list = this.#waiters.get(name) ?? new Set<Waiter>()
          list.add(waiter)
          this.#waiters.set(name, list)
          entries.push({ name, waiter })
        }),
    )
    try {
      await Promise.all(promises)
    } finally {
      // 无论成败都清理本次注册的 waiter：清定时器、移出表，
      // 避免 Promise.all 提前结算后其余 waiter 泄漏。
      for (const { name, waiter } of entries) this.#removeWaiter(name, waiter)
    }
  }

  /**
   * 登记依赖方：服务撤下时它会被停用。
   * 只登记当前确实存在的服务——`use()` 在 apply 成功后才调用，此时 inject 均已就绪；
   * 若期间已被撤下，跳过即可，不制造指向空气的索引。
   */
  track(names: readonly string[], dependent: ServiceDependent): void {
    for (const name of names) {
      if (!this.#services.has(name)) continue
      const list = this.#dependents.get(name) ?? new Set<ServiceDependent>()
      list.add(dependent)
      this.#dependents.set(name, list)
    }
  }

  /** 解除登记；ctx 独立停用（插件禁用）或加载失败时调用，避免容器里残留死引用。 */
  untrack(names: readonly string[], dependent: ServiceDependent): void {
    for (const name of names) {
      const list = this.#dependents.get(name)
      if (list === undefined) continue
      list.delete(dependent)
      if (list.size === 0) this.#dependents.delete(name)
    }
  }

  /** close() 调用：reject 所有仍在等待的 waiter，解除挂起的 use()。 */
  rejectAllWaiters(reason: string): void {
    for (const list of this.#waiters.values()) {
      for (const waiter of list) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(reason))
      }
    }
    this.#waiters.clear()
  }

  /**
   * 服务撤下后停用其依赖方。
   *
   * 先摘除索引再逐个 dispose：停用过程中若有新 ctx 依赖同名服务
   * （撤下后重新 provide 的场景），它属于新的一代，不应被本次撤下波及。
   * 串行执行保证顺序确定；单个失败不阻断其余停用，最后聚合抛错。
   */
  async #disposeDependents(name: string): Promise<void> {
    const dependents = this.#dependents.get(name)
    if (dependents === undefined) return
    this.#dependents.delete(name)

    const errors: unknown[] = []
    const failed: string[] = []
    for (const dependent of dependents) {
      try {
        await dependent.dispose()
      } catch (error) {
        errors.push(error)
        failed.push(dependent.name)
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `service "${name}" removed; failed to dispose dependents: ${failed.join(', ')}`,
      )
    }
  }

  #removeWaiter(name: string, waiter: Waiter): void {
    clearTimeout(waiter.timer)
    const list = this.#waiters.get(name)
    if (list === undefined) return
    list.delete(waiter)
    if (list.size === 0) this.#waiters.delete(name)
  }

  #flushWaiters(name: string): void {
    const list = this.#waiters.get(name)
    if (list === undefined) return
    this.#waiters.delete(name)
    for (const waiter of list) {
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
  }
}
