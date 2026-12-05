/** 插件协议、回调类型与生命周期状态。 */
export * from './types.ts'
/** effect 栈（Scope = 简化版 Fiber）。 */
export * from './scope.ts'
/** 事件总线。 */
export * from './events.ts'
/** 服务容器。 */
export * from './services.ts'
/** Context（组合 Scope + EventBus + ServiceContainer）与 createRoot() 工厂。 */
export * from './context.ts'
