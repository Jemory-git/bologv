/**
 * 应用服务上下文：组合根启动完成后，交给 HTTP 路由与 Electron 生命周期层消费。
 *
 * 类型放在 service 内，避免服务层反向依赖 boot/index.ts；boot/index.ts 负责构造并返回它。
 */

import type { AgentRegistry, RunOrchestrator } from '@pkg/agents'
import type { Context, CordisEvents } from '@pkg/cordis'
import type { LoopRegistry, RunEvents, Runs } from '@pkg/loop'
import type { ProjectManager } from '@pkg/projects'
import type { ApprovalEvents, ApprovalService } from '@pkg/approval/types.ts'
import type { SandboxEvents, SandboxService } from '@pkg/sandbox/types.ts'
import type { SessionEvents, SessionManager, SessionProjectService } from '@pkg/session'

/** 主进程事件契约：内核事件 + 会话域事件（落盘事实） + 循环域事件（瞬时运行态） + 沙箱/审批域事件（保护状态与挂起清单）。 */
export type AppEvents = CordisEvents & SessionEvents & RunEvents & SandboxEvents & ApprovalEvents

export interface Booted {
  root: Context<AppEvents>
  sessionManager: SessionManager
  /** 项目域：项目清单的唯一读写入口；默认项目始终存在。 */
  projects: ProjectManager
  /** 会话 → 项目：路由据此解析本轮的项目名与工作目录。 */
  sessionProjects: SessionProjectService
  /** agent 注册表：会话与路由据此解析 agent 与循环。 */
  agents: AgentRegistry
  /** 运行编排：按当前 agent 选循环，并在移交后接力。路由只发起一次运行。 */
  orchestrator: RunOrchestrator
  /** 已注册的循环实现；按 agent 声明的 loopKind 取用。 */
  loops: LoopRegistry
  /** 运行态：历史接口据此恢复刷新后的运行状态与快照。 */
  runs: Runs
  /** 窄审批：HTTP 裁决与挂起查询的唯一入口。 */
  approval: ApprovalService
  /** OS 沙箱：设置路由读保护状态、切换档位。 */
  sandbox: SandboxService
  plugins: string[]
  /** 会话根目录；每个会话一个子目录。 */
  sessionsRoot: string
}
