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
 */

import type { Disposer, Listener, Plugin } from './types.ts'
import { EventBus, type CordisEvents } from './events.ts'
import { Scope } from './scope.ts'
import { ServiceContainer } from './services.ts'

/** 全局共享标记：根 context close() 后，所有 use() 都会抛错。 */
interface DisposedRef {
  current: boolean
}

export function createRoot<E extends CordisEvents = CordisEvents>(): Context<E> {
  const disposed: DisposedRef = { current: false }
  const services = new ServiceContainer()
  const events = new EventBus()
  return new Context<E>(services, events, disposed, 'root')
}

export class Context<E extends CordisEvents = CordisEvents> {
  /** 服务容器：全局共享，所有 Context 共用同一张表。 */
  readonly services: ServiceContainer
  /** 事件总线：全局共享。 */
  readonly events: EventBus
  /** 本 ctx 的 effect 栈；每个 Context（包括子 context）独立拥有。 */
  readonly scope: Scope
  /** ctx 名；根为 'root'，子 context 取 plugin.name。 */
  readonly name: string

  /** 指向根 context 的 disposed 标记；全部 context 共享。 */
  readonly #disposed: DisposedRef

  /** 本 ctx 在父 ctx effect 栈里的 disposer（清理的是本 ctx）；dispose() 时凭它从父栈精确摘除。 */
  #parentScope: Scope | undefined
  #parentDisposer: Disposer | undefined
  /**
   * 本 ctx 声明的依赖服务名（仅 use() 创建的插件 ctx 有值）。
   * 独立停用时凭它解除容器里的 dependents 登记，避免死引用。
   */
  #injected: string[] = []

  constructor(
    services: ServiceContainer,
    events: EventBus,
    disposed: DisposedRef,
    name: string,
  ) {
    this.services = services
    this.events = events
    this.scope = new Scope()
    this.name = name
    this.#disposed = disposed
  }

  // -- 服务容器委托 ---------------------------------------------------------

  get<T>(name: string): T | undefined {
    return this.services.get<T>(name)
  }

  require<T>(name: string): T {
    return this.services.require<T>(name)
  }

  /**
   * 提供一项能力；同名重复提供直接报错，避免静默覆盖。
   * 返回 disposer 同时登记到本 ctx 的 effect 栈里，卸载时自动回收。
   */
  provide<T>(name: string, value: T): Disposer {
    const disposer = this.services.provide<T>(name, value)
    return this.scope.effect(disposer)
  }

  async wait(names: string[]): Promise<void> {
    return this.services.wait(names)
  }

  // -- 事件总线委托 ---------------------------------------------------------

  /** 注册监听器；返回 disposer，同时登记进 Scope 栈。事件名与 payload 受 E 约束。 */
  on<K extends keyof E & string>(event: K, listener: (payload: E[K]) => void): Disposer {
    const disposer = this.events.on(event, listener as Listener)
    return this.scope.effect(disposer)
  }

  emit<K extends keyof E & string>(event: K, payload: E[K]): void {
    this.events.emit(event, payload)
  }

  // -- Scope 委托 -----------------------------------------------------------

  /** 登记一个清理动作；这是「注册即 effect」的统一入口。 */
  effect(disposer: Disposer): Disposer {
    return this.scope.effect(disposer)
  }

  /** 本 ctx 是否已卸载（根 ctx 除外——根 ctx 只在 close() 后 disposed）。 */
  get isDisposed(): boolean {
    return this.scope.isDisposed
  }

  /** 逆序回收本 ctx 的全部贡献，并从父 ctx 摘除自身登记。幂等。 */
  async dispose(): Promise<void> {
    try {
      await this.scope.dispose()
    } finally {
      // 先退订依赖索引：本 ctx 可能正作为「服务撤下」的连锁停用者执行，
      // 容器里的同名索引此时已被摘除，untrack 幂等，不会误伤新一代依赖方。
      this.services.untrack(this.#injected, this)
      this.#injected = []
      // 回收抛错也要摘除，避免父栈残留指向已卸载 ctx 的死闭包。
      if (this.#parentScope !== undefined && this.#parentDisposer !== undefined) {
        this.#parentScope.remove(this.#parentDisposer)
        this.#parentScope = undefined
        this.#parentDisposer = undefined
      }
    }
  }

  // -- 子 ctx + 插件加载 --------------------------------------------------

  /** 创建子 ctx：共享 services + events（含事件契约 E），但独立 effect 栈。 */
  child(name: string): Context<E> {
    return new Context<E>(this.services, this.events, this.#disposed, name)
  }

  /** 使用插件：等依赖 → 子 ctx apply → 登记依赖与回收。对象插件与函数插件都支持。 */
  async use(plugin: Plugin, config?: Record<string, unknown>): Promise<Context<E>> {
    if (this.#disposed.current) throw new Error('context is disposed')
    const { name, inject, apply } = normalizePlugin(plugin)
    const pluginCtx = this.child(name)

    this.emit('plugin/wait', { name, inject })
    try {
      await pluginCtx.wait(inject)
    } catch (error) {
      // 与 apply 失败路径对称：回收子 ctx（此刻为空栈，防御未来在 wait 前登记 effect 的改动），
      // 并补上插件名——wait 抛出的错误只点名缺失服务，不说谁在等。
      await pluginCtx.dispose().catch(() => {})
      throw new Error(
        `plugin "${name}" failed to resolve dependencies: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }

    if (this.#disposed.current) throw new Error('context is disposed')
    this.emit('plugin/start', name)
  
    try {
      await apply(pluginCtx, config)
    } catch (error) {
      // apply 中途失败：立即回收子 ctx 已注册的贡献，避免服务/监听残留全局表。
      try {
        await pluginCtx.dispose()
      } catch (disposeError) {
        console.error(`[cordis] disposing failed plugin "${name}" threw:`, disposeError)
      }
      throw error
    }
    // 把子 ctx 的 disposer 登记进父栈，并让子 ctx 持有同一引用：
    // 子 ctx 被独立 dispose()（如插件禁用）时凭它从父栈精确移除，不累积死闭包。
    const disposer: Disposer = () => pluginCtx.dispose()
    this.scope.effect(disposer)
    pluginCtx.#parentScope = this.scope
    pluginCtx.#parentDisposer = disposer
    // 依赖登记先于 ready 广播：监听方可能在 ready 回调里立即撤下服务，
    // 若此时还没登记，本插件就会带着已失效的依赖继续活着。
    pluginCtx.#injected = inject
    this.services.track(inject, pluginCtx)
    this.emit('plugin/ready', name)
    return pluginCtx
  }

  /** 关闭整个应用：标记 disposed → reject 挂起的 waiter → 回收根 ctx 的全部贡献。 */
  async close(): Promise<void> {
    this.#disposed.current = true
    // 解除所有挂起的 wait()，让卡住的 use() 抛错而非永久挂起。
    this.services.rejectAllWaiters('context is disposed')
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
