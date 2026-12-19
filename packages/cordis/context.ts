/**
 * Context —— 插件拿到的 ctx：服务访问 + 事件总线 + 独立的 effect 栈。
 *
 * 术语严格区分：
 *   Context  插件拿到的 ctx；共享服务表与事件总线；
 *   Scope    effect 栈，只属于某个 Context，负责登记与逆序回收。
 *
 * 根 context 通过 createRoot() 创建；子 context 通过 ctx.child(name) 创建。
 * 子 context 共享服务表和事件总线，但拥有独立的 Scope ——
 * Context + Scope 合起来对应官方 cordis 的 Fiber：每个插件在自己的 Scope
 * 里注册 effect，卸载时逆序回收。
 *
 * 设计约束（来自原项目 vendor/cordis）：
 * 1. 内核不含任何业务代码，能力全部由插件提供。
 * 2. 注册即 effect：provide / on / effect 都返回 disposer，卸载时逆序回收。
 * 3. 依赖解析是「等待服务可用」，与插件加载顺序无关。
 * 4. 生命周期状态机：pending → loading → active，失败落 failed，卸载走 unloading → disposed。
 */

import type { Disposer, Listener, Plugin, PluginState } from './types.ts'
import { EventBus, type CordisEvents } from './events.ts'
import { Scope } from './scope.ts'
import { ServiceContainer } from './services.ts'
import { errorMessage } from '@pkg/errors'

/** 全局共享标记：根 context close() 后，所有 use() 都会抛错。 */
interface RootDisposedRef {
  current: boolean
}

export function createRoot<E extends CordisEvents = CordisEvents>(): Context<E> {
  const rootDisposed: RootDisposedRef = { current: false }
  const serviceContainer = new ServiceContainer()
  const eventBus = new EventBus()
  return new Context<E>(serviceContainer, eventBus, rootDisposed, 'root')
}

export class Context<E extends CordisEvents = CordisEvents> {
  /** 服务容器：全局共享，所有 Context 共用同一张表。 */
  readonly serviceContainer: ServiceContainer
  /** 事件总线：全局共享。 */
  readonly eventBus: EventBus
  /** 本 ctx 的 effect 栈；每个 Context（包括子 context）独立拥有。 */
  readonly scope: Scope
  /** ctx 名；根为 'root'，子 context 取 plugin.name。 */
  readonly name: string

  /** 指向根 context 的 disposed 标记；全部 context 共享。 */
  readonly #rootDisposed: RootDisposedRef

  /** 本 ctx 在父 ctx effect 栈里的 disposer（清理的是本 ctx）；dispose() 时凭它从父栈精确摘除。 */
  #parentScope: Scope | undefined
  #parentDisposer: Disposer | undefined
  /**
   * 本 ctx 声明的依赖服务名（仅 use() 创建的插件 ctx 有值）。
   * 独立停用时凭它解除容器里的 dependents 登记，避免死引用。
   */
  #injected: string[] = []
  /** 本 ctx 的生命周期状态；根 ctx 恒为 active，子 ctx 由 use() 驱动。 */
  #state: PluginState = 'active'
  /** 当前这次加载（wait + apply）；dispose() 需要等它收敛后再回收 effect。 */
  #loading: Promise<void> | undefined
  /** 卸载 Promise；并发调用返回同一份，保证只回收一次。 */
  #disposePromise: Promise<void> | undefined
  /** 资源回收 Promise；加载失败与正常停用共用，保证只回收一次。 */
  #cleanupPromise: Promise<void> | undefined

  constructor(
    serviceContainer: ServiceContainer,
    eventBus: EventBus,
    rootDisposed: RootDisposedRef,
    name: string,
  ) {
    this.serviceContainer = serviceContainer
    this.eventBus = eventBus
    this.scope = new Scope()
    this.name = name
    this.#rootDisposed = rootDisposed
  }

  // -- 服务容器委托 ---------------------------------------------------------

  get<T>(name: string): T | undefined {
    return this.serviceContainer.get<T>(name)
  }

  require<T>(name: string): T {
    return this.serviceContainer.require<T>(name)
  }

  /**
   * 提供一项能力；同名重复提供直接报错，避免静默覆盖。
   * 返回 disposer 同时登记到本 ctx 的 effect 栈里，卸载时自动回收。
   */
  provide<T>(name: string, value: T): Disposer {
    const disposer = this.serviceContainer.provide<T>(name, value)
    return this.scope.effect(disposer)
  }

  async wait(names: string[]): Promise<void> {
    return this.serviceContainer.wait(names)
  }

  // -- 事件总线委托 ---------------------------------------------------------

  /** 注册监听器；返回 disposer，同时登记进 Scope 栈。事件名与 payload 受 E 约束。 */
  on<K extends keyof E & string>(event: K, listener: (payload: E[K]) => void): Disposer {
    const disposer = this.eventBus.on(event, listener as Listener)
    return this.scope.effect(disposer)
  }

  emit<K extends keyof E & string>(event: K, payload: E[K]): void {
    this.eventBus.emit(event, payload)
  }

  // -- Scope 委托 -----------------------------------------------------------

  /** 登记一个清理动作；这是「注册即 effect」的统一入口。 */
  effect(disposer: Disposer): Disposer {
    return this.scope.effect(disposer)
  }

  /** 本 ctx 的 effect 栈是否已回收（failed 与 disposed 都为 true）。 */
  get isDisposed(): boolean {
    return this.scope.isDisposed
  }

  /** 本 ctx 的生命周期状态；根 ctx 恒为 active。 */
  get state(): PluginState {
    return this.#state
  }

  /**
   * 停用本 ctx：等待进行中的加载收敛 → 逆序回收 effect → 置 disposed。
   * 幂等——并发调用返回同一个 Promise；失败清理也复用同一份资源回收。
   */
  async dispose(): Promise<void> {
    this.#disposePromise ??= (async () => {
      // failed 已由 use() 的失败分支回收过，不再展示 unloading；
      // 直接复用 #cleanup() 并把终态落到 disposed。
      if (this.#state !== 'failed' && this.#state !== 'disposed') {
        this.#setState('unloading')
      }
      // apply 期间被停用：先让这次加载收敛，期间注册的 effect 仍进 scope，
      // 随后统一逆序回收；apply 的失败由 use() 侧记录为 failed。
      if (this.#loading !== undefined) {
        try {
          await this.#loading
        } catch {
          // 失败原因已由 use() 处理；这里只关心「已收敛」。
        }
      }
      try {
        await this.#cleanup()
      } finally {
        // 清理抛错也要进入终态，避免调用方卡在 unloading。
        this.#setState('disposed')
      }
    })()
    return this.#disposePromise
  }

  /** 回收本 ctx 的全部贡献：effect 栈、依赖索引、父栈登记；幂等。 */
  #cleanup(): Promise<void> {
    this.#cleanupPromise ??= (async () => {
      try {
        await this.scope.dispose()
      } finally {
        // 先退订依赖索引：本 ctx 可能正作为「服务撤下」的连锁停用者执行，
        // 容器里的同名索引此时已被摘除，untrack 幂等，不会误伤新一代依赖方。
        this.serviceContainer.untrack(this.#injected, this)
        this.#injected = []
        // 回收抛错也要摘除，避免父栈残留指向已卸载 ctx 的死闭包。
        if (this.#parentScope !== undefined && this.#parentDisposer !== undefined) {
          this.#parentScope.remove(this.#parentDisposer)
          this.#parentScope = undefined
          this.#parentDisposer = undefined
        }
      }
    })()
    return this.#cleanupPromise
  }

  /** 状态迁移 + 广播；同一状态不重复发。 */
  #setState(state: PluginState, extra?: { inject?: string[]; error?: unknown }): void {
    if (this.#state === state) return
    this.#state = state
    this.emit('plugin/state', { name: this.name, state, ...extra })
  }

  // -- 子 ctx + 插件加载 --------------------------------------------------

  /** 创建子 ctx：共享 serviceContainer + eventBus（含事件契约 E），但独立 effect 栈。 */
  child(name: string): Context<E> {
    return new Context<E>(this.serviceContainer, this.eventBus, this.#rootDisposed, name)
  }

  /** 使用插件：等依赖 → 子 ctx apply → 登记依赖与回收。对象插件与函数插件都支持。 */
  async use(plugin: Plugin, config?: Record<string, unknown>): Promise<Context<E>> {
    // 根关闭、父 ctx 已卸载、或父 ctx 正在停用时不再接受新插件；
    // 否则子 ctx 会挂进一个已回收（或即将回收）的 effect 栈。
    // loading 是合法父状态：插件在自己的 apply 里装配子插件。
    if (
      this.#rootDisposed.current
      || this.scope.isDisposed
      || (this.#state !== 'active' && this.#state !== 'loading')
    ) {
      throw new Error('context is disposed')
    }
    const { name, inject, apply } = normalizePlugin(plugin)
    const pluginCtx = this.child(name)
    pluginCtx.#setState('pending', { inject })

    // 阶段标记只用于失败时区分「等依赖失败」与「apply 失败」的报错文案。
    let phase: 'wait' | 'apply' | 'closed' = 'wait'
    const loading = (async () => {
      await pluginCtx.wait(inject)
      // 等待期间根被关闭或本 ctx 已开始卸载：不再进入 apply。
      if (this.#rootDisposed.current || pluginCtx.#disposePromise !== undefined) {
        phase = 'closed'
        throw new Error('context is disposed')
      }
      pluginCtx.#setState('loading')
      phase = 'apply'
      await apply(pluginCtx, config)
    })()
    pluginCtx.#loading = loading
    // 失败由下面的 await 观察；先挂一个 catch，避免 dispose() 先消费时出现未处理拒绝。
    void loading.catch(() => {})

    try {
      await loading
    } catch (error) {
      const failure = phase === 'wait'
        ? new Error(
            `plugin "${name}" failed to resolve dependencies: ${errorMessage(error)}`,
            { cause: error },
          )
        : error
      // 回收已注册的贡献，避免服务 / 监听残留全局表；若期间已开始卸载，交给 dispose() 收敛。
      try {
        await pluginCtx.#cleanup()
      } catch (cleanupError) {
        console.error(`[cordis] disposing failed plugin "${name}" threw:`, cleanupError)
      }
      if (pluginCtx.#disposePromise === undefined) {
        pluginCtx.#setState('failed', { error: failure })
      }
      throw failure
    }

    // 加载期间根被关闭或本 ctx 已开始卸载：不登记父栈、不进依赖索引，直接回收。
    if (this.#rootDisposed.current || this.scope.isDisposed || pluginCtx.#disposePromise !== undefined) {
      await pluginCtx.dispose()
      return pluginCtx
    }

    // 把子 ctx 的 disposer 登记进父栈，并让子 ctx 持有同一引用：
    // 子 ctx 被独立 dispose()（如插件禁用）时凭它从父栈精确移除，不累积死闭包。
    const disposer: Disposer = () => pluginCtx.dispose()
    this.scope.effect(disposer)
    pluginCtx.#parentScope = this.scope
    pluginCtx.#parentDisposer = disposer
    // 依赖登记先于 active 广播：监听方可能在回调里立即撤下服务，
    // 若此时还没登记，本插件就会带着已失效的依赖继续活着。
    pluginCtx.#injected = inject
    this.serviceContainer.track(inject, pluginCtx)
    pluginCtx.#setState('active')
    return pluginCtx
  }

  /** 关闭整个应用：标记 disposed → reject 挂起的 waiter → 回收根 ctx 的全部贡献。 */
  async close(): Promise<void> {
    this.#rootDisposed.current = true
    // 解除所有挂起的 wait()，让卡住的 use() 抛错而非永久挂起。
    this.serviceContainer.rejectAllWaiters('context is disposed')
    await this.dispose()
  }
}

/** 统一的插件元数据形态。 */
interface NormalizedPlugin {
  name: string
  inject: string[]
  apply(ctx: Context<any>, config?: Record<string, unknown>): void | Promise<void>
}

/** 对象插件与函数插件归一化：函数插件用函数名作 ctx 名，inject 挂在函数属性上。 */
function normalizePlugin(plugin: Plugin): NormalizedPlugin {
  if (typeof plugin === 'function') {
    return {
      name: plugin.name || '<anonymous>',
      inject: plugin.inject ?? [],
      apply: plugin,
    }
  }
  return {
    name: plugin.name,
    inject: plugin.inject ?? [],
    apply: (ctx, config) => plugin.apply(ctx, config),
  }
}
