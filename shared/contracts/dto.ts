/**
 * API 请求/响应类型定义：前后端契约的单一来源。
 *
 * 落在 shared/，service 与 ui 两侧 tsconfig 都覆盖这里：
 * 路由 handler 和 ui/http 的客户端函数签名共同消费这份。
 */

import type { MainPluginInfo } from '@pkg/main-plugins'
import type { RunStatus } from '@pkg/loop'
import type { ReferenceMeta } from '@pkg/session/references.ts'
import type { SessionEvent } from '@pkg/session/types.ts'
import type { Skill, SkillOwner, SkillScope, SkillSummary } from '@pkg/skills'
import type { ToolCatalogItem, ToolSettingsEntry } from '@pkg/tools'
import type { ModelPreferences, Vendor } from '@pkg/models'
import type { SandboxInstallState, SandboxMode, SandboxNetworkSettings, SandboxSettings, SandboxStatus } from '@pkg/sandbox/types.ts'
import type { ApprovalPolicy, ApprovalRequest } from '@pkg/approval/types.ts'

/** skill 类型原样透出：UI 消费 DTO 即可，不必再认 @pkg 路径。 */
export type { Skill, SkillOwner, SkillScope, SkillSummary } from '@pkg/skills'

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

/** chat 返回本轮是否完成；paused 表示工具结果已保存，可通过 resume 接口授权继续。 */
export interface ChatResponse {
  ok: true
  status: 'done' | 'paused'
}

export interface ChatAbortResponse {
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
  /** 当前 agent id：移交后是接手方，未移交时为创建时的 agent。 */
  agentId: string
  /** 所属 project id；会话身份的一部分。 */
  projectId: string
  /** 展示标题：用户重命名 > 首条用户消息 > 「会话 xxxxxx」。 */
  title: string
  /** 最后一条事件的时间（epoch ms）；0 表示无事件。 */
  lastActive: number
  /** 最后一条消息的截断文本，供列表辅助展示。 */
  preview: string
  /** 会话在磁盘上的根目录；供「在文件管理器中打开」使用。 */
  dir: string
  /** 是否有一轮在跑：界面据此禁用删除入口（服务端同样拒绝运行中删除）。 */
  running: boolean
}

/** POST /api/sessions 请求体：可选指定 agent / 项目，省略时用默认 agent 与默认项目。 */
export interface SessionCreateRequest {
  agentId?: string
  projectId?: string
}

export interface SessionCreateResponse {
  id: string
  /** 创建时的 agent（origin）；移交后会由接手方成为当前 agent，见 SessionSummary.agentId。 */
  originAgentId: string
  /** 该会话绑定的项目；创建时确定，之后不变。 */
  projectId: string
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
  /** 当前 agent；移交后为接手方，切换会话时前端据此展示当前 agent。 */
  agentId: string
  /** 父会话 id；顶层会话为 null。子会话只经下钻模态读取，不进会话列表。 */
  parentId: string | null
  events: SessionEvent[]
  /** 该会话是否有一轮在跑：刷新/切换后前端据此恢复运行态。 */
  running: boolean
  /** 当前运行态快照（「正在下载 …」）；运行中但尚未发出首个快照时缺省。 */
  runStatus?: RunStatus
}

/** 思考全文：事件里只有摘要，展开时按 seq 单独读取。 */
export interface SessionReasoningResponse {
  text: string
}

// —— Projects ——

/**
 * 默认项目的内置定义：id 与显示名都属于项目契约，UI 直接取用。
 * 经项目包透出，UI 不必再认 @pkg 路径（types.ts 只有类型与常量，不含 node:fs）。
 */
export { DEFAULT_PROJECT_ID, DEFAULT_PROJECT_NAME } from '@pkg/projects/types.ts'

/** 项目信息：一个工作目录的命名锚点，会话通过 projectId 绑定。 */
export interface ProjectInfo {
  id: string
  name: string
  /** 工作目录绝对路径；fs 沙箱根 + shell cwd + prompt 工作目录同源。 */
  dir: string
  createdAt: number
}

export type ProjectsListResponse = ProjectInfo[]

/** POST /api/projects 请求体：名称非空、目录必须是已存在的绝对路径。 */
export interface ProjectCreateRequest {
  name: string
  dir: string
}

export interface ProjectCreateResponse {
  project: ProjectInfo
}

export interface ProjectRenameRequest {
  name: string
}

export interface ProjectRenameResponse {
  project: ProjectInfo
}

export interface ProjectDeleteResponse {
  id: string
  /** 随项目一并删除的会话 id 列表（删项目即删其下会话，不保留）。 */
  removedSessionIds: string[]
}

// —— Agents ——

/** agent 定义（只读展示信息）：全部 agent 都可作为主对话入口与移交目标。 */
export interface AgentInfo {
  id: string
  name: string
  description: string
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

// —— Sandbox & Approval ——

/** 沙箱与审批类型原样透出：UI 消费 DTO 即可，不必再认 @pkg 路径。 */
export type { SandboxInstallState, SandboxMode, SandboxNetworkSettings, SandboxSettings, SandboxStatus } from '@pkg/sandbox/types.ts'
export { PRESET_ALLOWED_DOMAINS } from '@pkg/sandbox/types.ts'
export type { ApprovalDecision, ApprovalPolicy, ApprovalRequest, ApprovalScope } from '@pkg/approval/types.ts'

/** GET /api/settings/sandbox：设置现值 + 当前保护状态快照 + Windows 组件安装状态。 */
export interface SandboxSettingsResponse {
  settings: SandboxSettings
  status: SandboxStatus
  installState?: SandboxInstallState
}

/** POST /api/settings/sandbox/install：异步发起安装（一次 UAC），结果经状态事件回流。 */
export interface SandboxInstallResponse {
  ok: true
}

/** 局部更新：各字段都可单独提交，服务端与磁盘现值合并后整体校验。 */
export interface SandboxSettingsPutRequest {
  mode?: SandboxMode
  approvalPolicy?: ApprovalPolicy
  srtWinPath?: string
  network?: SandboxNetworkSettings
}

export interface SandboxSettingsPutResponse {
  ok: true
}

/** POST /api/approval/:requestId/decide：裁决一条挂起请求。 */
export interface ApprovalDecideRequest {
  decision: 'allow' | 'deny'
  /** session 且 allow 时按工具名记忆到本会话（仅内存，重启失效）。 */
  scope: 'once' | 'session'
}

export interface ApprovalDecideResponse {
  ok: true
}

/** GET /api/approval/pending：挂起中的请求（刷新后据此判活旧卡片）。 */
export interface ApprovalPendingResponse {
  requests: ApprovalRequest[]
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

/** GET /api/skills：skill 目录（内置只读 + 外置可编辑）。 */
export interface SkillsResponse {
  skills: SkillSummary[]
}

/** skill 详情：正文 + 来源与归属，内置 skill 也可查看。 */
export interface SkillDetail extends Skill {
  scope: SkillScope
  /** 'shared' 为公共；否则为所属 agentId（仅该 agent 可见）。 */
  owner: SkillOwner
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

/** 创建请求：归属只在创建时确定，之后不可改（目录位置就是归属）。 */
export interface SkillCreateRequest extends SkillPutRequest {
  name: string
  /** 'shared' 为公共；否则为 agentId，仅该 agent 可见。 */
  owner: SkillOwner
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
