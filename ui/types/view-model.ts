/**
 * 渲染进程共享的视图类型。
 * 对话区投影与渲染行类型见 components/conversation/body/projection.ts。
 */

import type { SessionEvent } from '@pkg/session'

/** 对话区的一条：事件、系统提示或错误。 */
export type ConversationEntry =
  | { kind: 'event'; event: SessionEvent }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; text: string }

/** 侧边栏会话条目：后端给出标题、所属 agent 与项目；前端只补展示用时间文案，按 projectId 分组。 */
export interface SessionSummary {
  id: string
  agentId: string
  projectId: string
  title: string
  subtitle?: string
  /** 会话在磁盘上的根目录；供「在文件管理器中打开」使用。 */
  dir: string
}
