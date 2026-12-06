/**
 * API 请求/响应类型定义：前后端契约的单一来源。
 *
 * 落在 shared/，service 与 ui 两侧 tsconfig 都覆盖这里：
 * 路由 handler 和 ui/http 的客户端函数签名共同消费这份。
 */

import type { MainPluginInfo, MainPluginStatus } from '@pkg/main-plugins'
import type { LoopKind } from '@pkg/loop'
import type { ReferenceMeta } from '@pkg/session/references.ts'
import type { SessionEvent } from '@pkg/session/types.ts'
import type { Skill, SkillScope, SkillSummary } from '@pkg/skills'
import type { ToolCatalogItem, ToolSettingsEntry } from '@pkg/tools'
import type { ModelPreferences, Vendor } from '@pkg/models'

/** 技能类型原样透出：UI 消费 DTO 即可，不必再认 @pkg 路径。 */
export type { Skill, SkillScope, SkillSummary } from '@pkg/skills'

/** 主进程插件信息与状态原样透出：路由与 UI 共用同一份注册表契约。 */
export type { MainPluginInfo, MainPluginStatus } from '@pkg/main-plugins'

// —— Chat ——

export interface ChatRequest {
  /** 文本可以为空，但必须与 referencePaths 至少有一项。 */
  text: string
  /**
   * 参考文件的绝对路径，按输入框中的展示顺序排列。
   *
   * 只传路径、不传别名：类别（按扩展名）与「第几张」都从「路径 + 数组顺序」派生。
   * 投影时 user 消息只带「锚点 + 路径」，文档由模型调 read_file 读取、图片经 understand_image
   * 或（capable 模型）从快照内嵌；因此用户说「图片一 / 第三张图片 / cat.png」都能对上。
   */
  referencePaths: string[]
  /** 本轮写入的会话 id；后端会切换 active session 并写事件到该会话。 */
  sessionId: string
}

/** chat 只表示本轮完成；本轮事件经 IPC broadcast 推送，历史经 sessions API 拉取。 */
export interface ChatResponse {
  ok: true
}

// —— References ——

/** 检查本地文件路径，返回可用的元信息与逐条错误。 */
export interface InspectReferencesRequest {
  paths: string[]
}

export interface ReferenceInspectionError {
  path: string
  message: string
}

export interface InspectReferencesResponse {
  references: ReferenceMeta[]
  errors: ReferenceInspectionError[]
}

// —— Models ——

export type ModelsResponse = Vendor[]

export interface ModelsPutRequest {
  vendors: Vendor[]
}

export interface ModelsPutResponse {
  ok: true
}

export type ModelPreferencesResponse = ModelPreferences

export type ModelPreferencesPutRequest = ModelPreferences

export interface ModelPreferencesPutResponse {
  ok: true
}

// —— Sessions ——

export interface SessionSummary {
  id: string
  /** 所属 agent id；会话身份的一部分。 */
  agentId: string
  /** 展示标题：用户重命名 > 首条用户消息 > 「会话 xxxxxx」。 */
  title: string
  /** 最后一条事件的时间（epoch ms）；0 表示无事件。 */
  lastActive: number
  /** 最后一条消息的截断文本，供列表辅助展示。 */
  preview: string
}

/** POST /api/sessions 请求体：可选指定 agent，省略时用默认 agent。 */
export interface SessionCreateRequest {
  agentId?: string
}

export interface SessionCreateResponse {
  id: string
  /** 该会话绑定的 agent；创建时确定，之后不变。 */
  agentId: string
}

export interface SessionRenameRequest {
  title: string
}

export interface SessionRenameResponse {
  id: string
  title: string
}

export interface SessionDeleteResponse {
  id: string
}

export type SessionsListResponse = SessionSummary[]

export interface SessionEventsResponse {
  /** 会话绑定的 agent；切换会话时前端据此展示当前 agent。 */
  agentId: string
  events: SessionEvent[]
}

// —— Agents ——

/** 可用的 agent 定义（只读展示信息）。 */
export interface AgentInfo {
  id: string
  name: string
  description: string
  loopKind: LoopKind
}

export type AgentsResponse = AgentInfo[]

// —— External Plugins ——

/** 一个可用的外置插件：元信息来自 manifest.json，代码启用时才加载。 */
export interface ExternalPluginInfo {
  id: string
  label: string
  description?: string
  version?: string
  /** 入口文件名，相对插件目录；UI 负责拼成同源 URL。 */
  entry: string
}

/** 无法识别的插件目录：保留在清单里提示用户，而不是静默丢弃。 */
export interface ExternalPluginIssue {
  /** 目录名。 */
  dir: string
  /** 不可用原因。 */
  reason: string
}

export interface ExternalPluginsResponse {
  /** 外置插件根目录（绝对路径，供 UI 展示）。 */
  dir: string
  plugins: ExternalPluginInfo[]
  broken: ExternalPluginIssue[]
}

// —— Main Plugins ——

/** GET /api/main-plugins：主进程插件清单及当前启停状态。 */
export interface MainPluginsResponse {
  plugins: MainPluginInfo[]
}

/** PUT /api/main-plugins/:id：切换启用状态。 */
export interface MainPluginPutRequest {
  enabled: boolean
}

export interface MainPluginPutResponse {
  plugin: MainPluginInfo
}

// —— Plugins ——

export interface PluginSettingsResponse {
  enabled: string[]
  /** 已信任的外置插件条目（`id@version`）；用于判断启用时是否需要再次确认。 */
  trusted: string[]
}

/** 局部更新：两个字段都可单独提交，服务端与磁盘现值合并。 */
export interface PluginSettingsPutRequest {
  enabled?: string[]
  trusted?: string[]
}

export interface PluginSettingsPutResponse {
  ok: true
}

// —— Workspace ——

export interface WorkspaceSettingsResponse {
  /** 当前生效的工作目录（配置值不可用时为默认目录）。 */
  workingDir: string
}

export interface WorkspaceSettingsPutRequest {
  workingDir: string
}

export interface WorkspaceSettingsPutResponse {
  ok: true
  /** 已保存的规范化绝对路径。 */
  workingDir: string
}

// —— Health ——

export interface HealthResponse {
  ok: true
  timestamp: number
}

// —— Tools ——

export interface ToolCatalogResponse {
  tools: ToolCatalogItem[]
}

export type ToolSettingsResponse = Record<string, ToolSettingsEntry>

export type ToolSettingsPutRequest = Record<string, ToolSettingsEntry>

export interface ToolSettingsPutResponse {
  ok: true
}

// —— Skills ——

/** GET /api/skills：技能目录（内置只读 + 外置可编辑）。 */
export interface SkillsResponse {
  skills: SkillSummary[]
}

/** 技能详情：正文 + 来源，内置技能也可查看。 */
export interface SkillDetail extends Skill {
  scope: SkillScope
}

export interface SkillDetailResponse {
  skill: SkillDetail
}

/** 可编辑字段；name 只在创建时给出，之后不可改（目录名就是标识）。 */
export interface SkillPutRequest {
  uiName: string
  description: string
  body: string
}

export interface SkillCreateRequest extends SkillPutRequest {
  name: string
}

export interface SkillMutationResponse {
  skill: SkillSummary
}

export interface SkillDeleteResponse {
  ok: true
}

// —— Error ——

export interface ErrorResponse {
  error: string
}
