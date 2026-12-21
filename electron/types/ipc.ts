/**
 * IPC 通道的集中定义。主进程和 preload 共享这份契约。
 *
 * 注意：业务数据（chat、settings、会话历史）走 Koa HTTP server，
 * IPC 只保留 Electron/Node API 调用 + 事件推送通道。
 * Boot 通道只返回外壳信息，不携带业务数据。
 *
 * 载荷类型（BootInfo / WindowControlAction）定义在 shared/contracts/ipc.ts，
 * 由主进程、preload、渲染进程共用。
 */

export type { BootInfo, WindowControlAction } from '../../shared/contracts/ipc.ts'

/** IPC 通道名。 */
export const IPC = {
  boot: 'blg:boot',
  sessionEvent: 'blg:session-event',
  /** 运行态快照：只在运行期间推送，phase 为 idle 表示本轮收尾。 */
  runStatus: 'blg:run-status',
  /** 沙箱保护状态快照：降级必须明示，UI 据此显示保护等级徽标。 */
  sandboxStatus: 'blg:sandbox-status',
  /** 审批挂起清单全量快照：全局提示跨会话可见，刷新后经 GET /pending 补齐。 */
  approvalPending: 'blg:approval-pending',
  pluginsChanged: 'blg:plugins-changed',
  windowControl: 'blg:window-control',
  windowIsMaximized: 'blg:window-is-maximized',
  windowMaximizedChanged: 'blg:window-maximized-changed',
  pickReferences: 'blg:pick-references',
  pickDirectory: 'blg:pick-directory',
  previewReference: 'blg:preview-reference',
  revealPath: 'blg:reveal-path',
  openPath: 'blg:open-path',
} as const

// Boot 通道载荷：BootInfo（见 shared/contracts/ipc.ts）

// SessionEvent 通道 — payload 是 SessionEvent（对话消息/工具调用等会话事件）
// PluginsChanged 通道 — payload 是发生变化的时间戳，仅作重载信号
