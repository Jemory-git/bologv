/**
 * 渲染进程侧的 IPC 契约：preload 通过 contextBridge 把 window.bologv 暴露给页面。
 *
 * 载荷类型（BootInfo / WindowControlAction）来自 shared/contracts/ipc.ts，
 * 与主进程、preload 共用同一份定义；这里只描述窗口对象本身的形状。
 * 业务数据（含会话历史）走 HTTP，不走 IPC。
 */
import type { ApprovalRequest } from '@pkg/approval/types.ts'
import type { RunStatus } from '@pkg/loop'
import type { SandboxStatus } from '@pkg/sandbox/types.ts'
import type { ReferenceMeta, SessionEvent } from '@pkg/session'
import type { BootInfo, WindowControlAction } from '../../shared/contracts/ipc.ts'

export type { BootInfo, WindowControlAction } from '../../shared/contracts/ipc.ts'

/** preload 暴露的 API；没有 Electron 外壳时 window.bologv 不存在。 */
export interface BologvApi {
  boot(): Promise<BootInfo>
  windowControl(action: WindowControlAction): Promise<void>
  isWindowMaximized(): Promise<boolean>
  /** 打开系统文件选择框，返回本地绝对路径；取消时返回空数组。 */
  pickReferenceFiles(): Promise<string[]>
  /** 打开系统目录选择框，返回本地绝对路径；取消时返回 null。 */
  pickDirectory(title?: string): Promise<string | null>
  /** 打开独立预览窗口；同一路径已打开时聚焦已有窗口。 */
  previewReference(reference: ReferenceMeta): Promise<void>
  /** 在系统文件管理器中定位该文件：打开所在目录并选中。 */
  revealPath(path: string): Promise<void>
  /** 用系统默认方式打开路径：目录在文件管理器中打开，文件用关联程序打开。 */
  openPath(path: string): Promise<void>
  onWindowMaximizedChanged(callback: (isMaximized: boolean) => void): () => void
  onSessionEvent(callback: (event: SessionEvent) => void): () => void
  /** 订阅运行态快照（「正在思考 / 正在调用某工具」等）；返回退订函数。 */
  onRunStatus(callback: (status: RunStatus) => void): () => void
  /** 订阅沙箱保护状态快照（降级审批必须明示）；返回退订函数。 */
  onSandboxStatus(callback: (status: SandboxStatus) => void): () => void
  /** 订阅审批挂起清单全量快照（全局提示跨会话同步）；返回退订函数。 */
  onApprovalPending(callback: (requests: ApprovalRequest[]) => void): () => void
  /** 开发模式下插件源码变化时触发；返回退订函数。 */
  onPluginsChanged(callback: () => void): () => void
}
