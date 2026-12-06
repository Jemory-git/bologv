/**
 * 应用服务上下文：组合根启动完成后，交给 HTTP 路由与 Electron 生命周期层消费。
 *
 * 类型放在 service 内，避免服务层反向依赖 boot/index.ts；boot/index.ts 负责构造并返回它。
 */

import type { AgentRegistry } from '@pkg/agents'
import type { Context, CordisEvents } from '@pkg/cordis'
import type { LoopRegistry } from '@pkg/loop'
import type { SessionEvents, SessionManager } from '@pkg/session'

/** 主进程事件契约：内核事件 + 会话域事件。 */
export type AppEvents = CordisEvents & SessionEvents

export interface Booted {
  root: Context<AppEvents>
  sessionManager: SessionManager
  /** agent 注册表：会话与路由据此解析 agent 与循环。 */
  agents: AgentRegistry
  /** 已注册的循环实现；按 agent 的 loopKind 取用。 */
  loops: LoopRegistry
  plugins: string[]
  /** 会话根目录；每个会话一个子目录。 */
  sessionsRoot: string
  /** 文件类工具的沙箱根目录；启动时确定，IPC 与工具共用这一份。 */
  workingDir: string
}
