import type { Context } from './context.ts'

export type Disposer = () => void | Promise<void>
export type Listener = (payload: unknown) => void

/**
 * 插件生命周期状态。
 *
 * 加载：pending → loading → active；
 * 失败：pending / loading → failed（已回收贡献）；
 * 停用：任意非终态 → unloading → disposed。
 * failed 与 disposed 都表示 effect 栈已回收，区别只在语义与失败原因。
 */
export type PluginState =
  | 'pending'
  | 'loading'
  | 'active'
  | 'failed'
  | 'unloading'
  | 'disposed'

/**
 * 插件收到的 ctx 擦除为 Context<any>：事件契约由应用层在 createRoot<E>() 上聚合，
 * 插件不必知道自己被装进哪棵树。需要严格校验的插件可把 apply 参数标注成自己的事件集
 * （与 Context<any> 双向兼容），例如 registry 用 Context<UiPluginEvents>。
 */
export type PluginContext = Context<any>

/** 对象插件：显式声明 name / inject，apply 承担实际逻辑。 */
export interface PluginObject {
  /** 插件名，同时作为它自己的 ctx 名。 */
  name: string
  /**
   * 需要等待的服务名；服务撤下时插件会被自动停用。
   * 服务先提供还是先声明都无所谓。
   */
  inject?: string[]
  /** 依赖就绪后在子 ctx 里执行；函数返回即视为加载完成。 */
  apply(ctx: PluginContext, config?: Record<string, unknown>): void | Promise<void>
}

/**
 * 函数插件：函数本身即 apply，元数据（inject）挂在函数属性上。
 *
 * 注意：工厂（返回 Plugin 的函数）不是这个形态，必须在清单里先调用，
 * 把返回值交给 use()。直接传工厂会被当作 apply 调用，返回值被忽略。
 */
export interface PluginFunction {
  (ctx: PluginContext, config?: Record<string, unknown>): void | Promise<void>
  /** 需要等待的服务名。 */
  inject?: string[]
}

export type Plugin = PluginObject | PluginFunction
