/**
 * 工具域契约：Tool 定义 + 运行时 context + ToolManager 对外 Service。
 *
 * 工具本身是纯对象（不是 Cordis plugin），由 ToolManager plugin 统一发现、过滤、装配运行时能力。
 * 新增一个 tool = 在 impl/ 下加文件导出 Tool 对象 + discover.ts 清单加一行。
 */

import type { ModelCallLogs } from '@pkg/log/types.ts'
import type { ModelCategory, Modality } from '@pkg/models'
import type { LIMService } from '@pkg/models/image/types.ts'
import type { LLMService } from '@pkg/models/language/types.ts'
import type { SandboxInvocation, SandboxService } from '@pkg/sandbox/types.ts'
import type { ReferenceMeta } from '@pkg/session/references.ts'
import type { SessionPayload } from '@pkg/session/types.ts'
import type { Skill, SkillCatalog, SkillOwner } from '@pkg/skills'

// —— 运行时能力接口 ——

/** 文件系统工具能力（受沙箱约束，只暴露安全操作）。 */
export interface ToolFsApi {
  /** 沙箱根目录绝对路径：run 开始时绑定该会话的项目，整个 run 不变。readText/writeText 等接受相对路径。 */
  readonly rootDir: string
  /** 读取完整文本内容；超过大小上限抛错。字符截断由工具按自身展示预算处理，能力层不截断。 */
  readText(relPath: string): Promise<string>
  /** 读取文件为 base64（附带 MIME），用于图片类 tool 喂给多模态模型。 */
  readAsBase64(relPath: string): Promise<{ mime: string; data: string }>
  /** 写入文本文件；目录不存在时自动创建。 */
  writeText(relPath: string, content: string): Promise<void>
  /** 写入二进制文件（base64 入参）；目录不存在时自动创建。用于保存生成的图片等字节产物。 */
  writeBinary(relPath: string, base64: string): Promise<void>
  /** 列出目录下的条目。 */
  listDir(relPath: string): Promise<{ name: string; isDir: boolean }[]>
  /** 文件/目录元信息。 */
  stat(relPath: string): Promise<{ size: number; isDir: boolean; modified: number }>
}

/** Shell 执行结果：只表达「命令跑起来了，结果如何」。进程未启动请抛错，不在此伪装成失败退出。 */
export interface ShellResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** Shell 工具能力（超时限制 + 输出截断）。 */
export interface ToolShellApi {
  /** 以 shell 解释整条命令（管道、重定向、引号交由内壳处理）；超时终止复用退出码语义。 */
  exec(command: string, options?: { timeoutMs?: number; execution?: ToolExecution }): Promise<ShellResult>
}

/**
 * 会话暂存目录能力：每个会话一个独立目录（<scratchRoot>/<sessionId>）。
 *
 * 解决「中间产物无处落盘」：PTC 生成的分析结果、临时脚本、抓取数据放这里，
 * 既不污染用户的项目目录，也不会在切换项目后串到别的会话里。
 * 工具层按会话绑定路径；OS 沙箱按共享 scratchRoot 整根授权（会话间不隔离）。
 * 根在 run 开始时绑定该会话，整个 run 指向同一目录。
 */
export interface ToolScratchApi {
  /** 本 run 的会话暂存目录绝对路径。 */
  dir(): Promise<string>
  /** 写入文本（相对路径基于暂存目录，自动创建父目录）；返回写入的绝对路径。 */
  write(relPath: string, content: string): Promise<string>
  /** 写入二进制（base64 入参，相对路径基于暂存目录，自动创建父目录）；返回写入的绝对路径。用于截图等字节产物。 */
  writeBinary(relPath: string, base64: string): Promise<string>
  /** 读取文本（相对路径基于暂存目录）。 */
  read(relPath: string): Promise<string>
  /** 列出暂存目录根下的条目。 */
  list(): Promise<{ name: string; isDir: boolean }[]>
  /**
   * 执行暂存目录中的脚本：.js/.cjs/.mjs 用 Electron 内置 Node（ELECTRON_RUN_AS_NODE，零外部依赖），.py 用 PATH 的 python。
   * 不经过 shell——脚本路径与参数作为独立 argv 传递，天然免疫引号/空格转义问题。工作目录为暂存根。
   */
  run(relPath: string, args?: string[], options?: { timeoutMs?: number; execution?: ToolExecution }): Promise<ShellResult>
}

/**
 * 无头浏览器能力（Electron 离屏渲染）：无状态 v1 —— 渲染 + 提取 + 截图，不做交互。
 *
 * 能力层只交渲染后的原始 HTML 与截图字节；文本提取与输出预算归工具层
 * （与 web_fetch 共用 html-text 管线）。契约在此，实现在 service/browser（主进程），
 * boot 构造后经 config 注入 —— tools 包保持 node-only，不 import electron。
 */
export interface BrowserApi {
  render(input: BrowserRenderInput): Promise<BrowserRenderResult>
}

export interface BrowserRenderInput {
  /** 页面地址（http/https）；本机/私网目标被安全策略拦截。 */
  url: string
  /** CSS 选择器：等待该元素出现后再提取（异步 SPA 正文）。 */
  waitFor?: string
  /** 整体超时毫秒（导航 + 等待 + 提取 + 截图）；缺省由实现决定。 */
  timeoutMs?: number
  /** 是否截取视口截图。 */
  screenshot?: boolean
  /** 本次运行的取消信号：abort 时销毁窗口并抛出（循环按用户取消收尾）。 */
  signal?: AbortSignal
}

export interface BrowserRenderResult {
  /** 重定向后的最终地址（链接绝对化的 base）。 */
  url: string
  /** 渲染后的整页 HTML（document.documentElement.outerHTML）。 */
  html: string
  /** waitFor 选择器是否在超时内出现；未传 waitFor 时恒为 true。 */
  waitForMatched: boolean
  /** 视口截图（PNG）；仅在请求 screenshot 且截取成功时存在。 */
  screenshot?: { mime: string; base64: string; width: number; height: number }
}

// —— 应用自身信息 ——

/**
 * 应用自身的只读信息快照（boot 时确定），供 get_system_info 工具消费。
 * 与 fs / shell 能力无关：这些路径只用于「告诉用户在哪」，不授予任何读写权限。
 */
export interface SystemInfo {
  appVersion: string
  /** 应用安装目录；开发态为项目根。 */
  installDir: string
  /** 配置目录（models / tools / system 等 JSON）。 */
  settingsDir: string
  /** 会话日志目录。 */
  sessionsDir: string
  /** 外部二进制缓存目录。 */
  binariesDir: string
  platform: string
  arch: string
  electronVersion: string
  nodeVersion: string
}

// —— skill ——

// skill 契约见 @pkg/skills：内置与外置 skill 共用一份定义，
// 工具侧只消费合并后的目录（load_skill 展开正文）。

// —— Tool 运行时 context ——

/** 参考文件读取能力：读任意绝对路径（复用 references 校验规则），不受工具 fs 沙箱约束。 */
export interface ReferenceReaderApi {
  /** 检查路径返回元信息；无效/不支持抛错。 */
  inspect(path: string): Promise<ReferenceMeta>
  /** 读文本；缺失或非文本返回 null。 */
  readText(path: string): Promise<string | null>
  /** 读图片字节（base64 + mime）；缺失返回 null。 */
  readImage2B64(path: string): Promise<{ mime: string; data: string } | null>
}

/**
 * 模型需求：调用方声明「要什么能力」，不关心最终是哪个模型。
 *
 * 类别与输入模态缺一不可：
 *   - category 区分用途——language 可对话/理解，image/audio/video 是对应模态的生成模型；
 *   - inputModality 排除看不见/听不到的模型——同为 language，文本模型读不了图。
 * 例：理解图片 = { category: 'language', inputModality: 'image' }；只按 category 会误取生成模型。
 */
export interface ModelRequirement {
  category: ModelCategory
  inputModality: Modality
}

/**
 * skill 能力（工具视角）：按 agent 读取可见 skill + 新建外置 skill。
 *
 * 读取只有 forAgent 一个入口——可见性规则归 skill 域，工具拿到的视图天然不含越界 skill。
 * 名称占用判断与写入是全局语义（skill 名全局唯一），与「本 agent 可见」分开表达。
 * 删除与热更新不暴露给工具——写入的归属由调用方从 ToolExecution.agentId 解析，
 * 服务层只负责重名校验、落盘与写后刷新。
 */
export interface ToolSkillCatalog {
  /** 某 agent 的可见视图（公共 ∪ 其私有）；越界 skill 的 get 返回 undefined。 */
  forAgent(agentId: string): SkillCatalog
  /** 名称是否已被占用（含其它 agent 的私有 skill 与内置 skill）。 */
  exists(name: string): boolean
  /** 新建外置 skill；已存在则抛 SkillExistsError。返回落盘目录。 */
  create(skill: Skill, owner: SkillOwner): Promise<string>
}

// —— 执行器委托 ——

/** 执行器目录条目：dispatch_agent 渲染选项所需的最小身份。 */
export interface ExecutorInfo {
  id: string
  name: string
  description: string
}

/** 委托结果：ok=false 表示执行器未能完成，content 是给模型看的结论（仍会回灌）。 */
export interface DispatchResult {
  ok: boolean
  content: string
  /** 子会话 id：完整执行过程记录在那里，UI 据此下钻；校验失败未创建子会话时为 null。 */
  childSessionId: string | null
}

/**
 * 执行器委托能力：对话 agent 把深度任务交给 executor agent 在子会话里运行。
 *
 * 契约放在 tools 域（dispatch 工具消费它），实现归 agents 域（dispatchPlugin）——
 * tools 不能反向 import agents / loop 的实现，否则成环。
 */
export interface AgentDispatchApi {
  /** 可委托的执行器目录。 */
  executors(): ExecutorInfo[]
  /**
   * 创建子会话并运行一轮执行器循环，返回最终报告。
   * 嵌套深度恒为 1：父会话本身是子会话时拒绝委托。
   */
  dispatch(input: {
    agentId: string
    task: string
    /** 发起委托的对话会话；用于嵌套校验与项目继承。 */
    parentSessionId: string
    /** 转发执行器运行态（阶段 + 当前项 + 进度），由 dispatch 工具接到 execution.report。 */
    report: (status: ToolReport) => void
    signal?: AbortSignal
  }): Promise<DispatchResult>
}

export const AGENT_DISPATCH_SERVICE_NAME = 'agentDispatch'

/** tool/result.data 中「dispatch 产生的子会话 id」的约定键；UI 下钻据此识别。 */
export const CHILD_SESSION_DATA_KEY = 'childSessionId'

/**
 * 统一包含所有可能的能力字段；未配置的为 undefined。
 * boot 级能力（模型服务、pickModel、配置读取器）在 apply 时确定一次；
 * 会话级能力（fs / shell / scratch / logs / workingDir）由 ToolManager
 * 在每次 run 开始时按会话解析一次，此后整个 run 固定不变。
 */
export interface ToolRunContext {
  /** LLM 服务引用 —— tool 内部需要调模型时直接用。 */
  llm: LLMService
  /** 图片模型服务；未注册图片插件时为 undefined。 */
  lim?: LIMService
  /**
   * 本会话的模型日志：工具内部调 llm / lim 时透传两路句柄（http 写 http.log，model 写 model.log）。
   * 元信息上下文（metaCtx，无 session）下为 undefined，此时模型调用不记日志。
   */
  logs?: ModelCallLogs
  /** 文件系统能力；执行上下文始终注入，元信息上下文为 undefined。 */
  fs?: ToolFsApi
  /** Shell 能力；未启用时为 undefined。 */
  shell?: ToolShellApi
  /** 无头浏览器能力（Electron 离屏渲染）；未启用时为 undefined。 */
  browser?: BrowserApi
  /** 会话暂存目录能力；执行上下文始终注入，元信息上下文为 undefined。 */
  scratch?: ToolScratchApi
  /** OS 沙箱服务（三档保护）；执行上下文注入，元信息上下文为 undefined。 */
  sandbox?: SandboxService
  /** 工具注册表只读视图 —— 供 query_capabilities 等元工具枚举可用能力。 */
  tools: ToolRegistry
  /** 按需求挑选一个可用模型的配置 id（读取最新模型配置）；无匹配返回 undefined。 */
  pickModel(requirement: ModelRequirement): Promise<string | undefined>
  /** 搜索配置读取器（provider + apiKeyEnv），按请求时点读取最新配置；未注入时 web_search 提示未配置。 */
  getSearchConfig?: () => Promise<SearchConfig>
  /** 参考文件读取能力（任意绝对路径）；未注入时为 undefined。 */
  referenceReader?: ReferenceReaderApi
  /** 应用自身信息；未注入时为 undefined。 */
  systemInfo?: SystemInfo
  /** 本 run 的工作目录（会话 → 项目 → path），与 fs / shell 同源；未注入时为 undefined。 */
  workingDir?: string
  /** skill 目录（全局单例）；可见范围由工具按 ToolExecution.agentId 收窄。未注入时 load_skill / create_skill 提示没有可用 skill。 */
  skills?: ToolSkillCatalog
  /** 执行器委托能力；未注入时 dispatch_agent 提示没有可用执行器。 */
  dispatch?: AgentDispatchApi
}

// —— Tool 定义 ——

/** 工具内部动作类型。这里只定义动作，中文措辞归 UI（见 run-status-label）。 */
export type ToolActivity = 'read' | 'write' | 'download' | 'unzip' | 'exec' | 'render' | 'generate' | 'dispatch'

/**
 * 进度：量化与展示分离——工具自己决定怎么算，UI 只负责怎么画。
 *
 * ratio 只服务进度条；text 保留原始量纲（字节 / 时长 / 帧数），信息量不丢。
 * 两者都可缺省：完全不可量化的工具（生图、读图）不发 progress；
 * 总量未知但已做功可量化时只发 text（如转码拿不到总时长）。
 */
export interface ToolProgress {
  /** 完成度 0..1；无法量化时缺省，UI 显示不定态而不是编一个百分比。 */
  ratio?: number
  /** 工具自报的量化文本（"22.5 / 90 MB"、"01:23 / 05:00"），UI 原样展示，不写句子。 */
  text?: string
}

/** 工具自报的运行状态：动作类型 + 可选细节与进度。 */
export interface ToolReport {
  activity: ToolActivity
  /** 具体对象（文件名、URL、命令摘要等），UI 原样拼接，不写句子。 */
  detail?: string
  progress?: ToolProgress
}

/**
 * 单次执行的上下文：随每次 run 变化，故不属于 ToolRunContext。
 * 两者分工：ToolRunContext 回答「工具能用什么能力」（按 run 解析后注入，构造即固定），
 * ToolExecution 回答「这次执行进行到哪」（report，以及将来的取消信号）。
 *
 * 注意它是个纯能力对象：loop 内部的节流、停表等通道细节不通过它暴露。
 */
export interface ToolExecution {
  /**
   * 本次调用所属会话与 agent：一次 run 的身份在 run 开始时冻结。
   * 后台运行期间用户可能切走会话，工具不得读「当前活跃会话」推断身份。
   */
  sessionId: string
  agentId: string
  /** 上报当前动作与可选进度。工具只描述「在做什么」，文案与节流都由调用方负责。 */
  report(status: ToolReport): void
  /**
   * 本轮的取消信号。支持取消的工具应在耗时操作中监听它并在 abort 时抛出；
   * 循环会把这类抛出识别为「用户取消」而非工具失败。
   */
  signal?: AbortSignal
  /** 本次调用标识（网络审批归属/落盘）；循环构造时注入。 */
  callId?: string
  /** 会话内步号（网络审批事件定位）。 */
  step?: number
  /** 落盘会话事件（网络审批 requested/decided）。 */
  record?: (payload: SessionPayload) => void
  /** UI 等待态回流（审批挂起时置 awaiting）。 */
  setWaiting?: (waiting: boolean) => void
  /** 本次调用的审批挂起状态；执行期超时按有效运行时间计算，不含审批等待。 */
  approvalWait?: ApprovalWaitState
}

/** 单次工具调用的审批挂起状态；由循环创建并驱动，工具只读取与订阅。 */
export interface ApprovalWaitState {
  isWaiting(): boolean
  /** 订阅挂起状态变化，并立即收到一次当前状态；返回取消订阅函数。 */
  subscribe(listener: (waiting: boolean) => void): () => void
}

/** 提取沙箱调用身份：callId/step/record 齐全才构成（缺身份的网络请求由沙箱侧拒绝）。 */
export function invocationOf(execution: ToolExecution | undefined): SandboxInvocation | undefined {
  if (!execution || execution.callId === undefined || execution.step === undefined || !execution.record) {
    return undefined
  }
  return {
    sessionId: execution.sessionId,
    callId: execution.callId,
    step: execution.step,
    record: execution.record,
    setWaiting: execution.setWaiting,
  }
}

/** 单个工具的完整定义。纯对象，不是 Cordis plugin。 */
export interface Tool {
  /** 全局唯一标识；LLM 通过此名发起调用。 */
  name: string
  /** 面向用户的短名称（如「生成图片」）；UI 展示工具调用时用它，模型仍只看到 name。 */
  uiName: string
  /** 自然语言描述，写给 LLM 看 —— LLM 基于此判断是否需要调这个工具。 */
  description: string
  /** JSON Schema，描述 args 的形状；LLM 按此生成参数。 */
  parameters: Record<string, unknown>
  /** 用户能否禁用此工具；false = 框架级工具，始终启用。默认 true。 */
  disableable?: boolean
  /** 用户能否修改 favorite；false = favorite 由框架固定（见 fixedFavorite）。默认 true。 */
  favoriteEditable?: boolean
  /** favoriteEditable=false 时固定的 favorite 值。默认 false。 */
  fixedFavorite?: boolean
  /** 执行工具逻辑。能力已在工厂构造时注入，run 收 args 与本次执行的 execution；返回纯文本或 {content, data}。 */
  run(args: Record<string, unknown>, execution?: ToolExecution): Promise<string | ToolResult> | string | ToolResult
}

/** 工具结果：模型可见文本 + 可选结构化副产物。 */
export interface ToolResult {
  /**
   * 是否成功。缺省视为成功。
   *
   * 与抛错的分工：可预期的否定结果（文件不存在、下载失败、参数写错）用它表达，
   * 内容是给模型看的结论，仍会回灌；抛错只留给意外故障（IO 崩、依赖缺失），
   * 由循环兜底成失败并加工错误信息。前者能带 data，后者不能。
   */
  ok?: boolean
  /** 模型可见的文本结果。 */
  content: string
  /**
   * 机器可读的结构化副产物（供 loop/投影消费）；自由形状，各工具自定义键。
   * 留下文件的工具用 ARTIFACTS_DATA_KEY 提交清单，UI 按轮收集后统一展示。
   */
  data?: Record<string, unknown>
}

/**
 * 工具产出物：留在本机磁盘上的一个独立文件（图片、文本、音视频等）。
 *
 * 结构直接复用 ReferenceMeta —— 「一个本地文件的身份信息」只有一份定义，
 * 于是图标、预览窗口、尺寸/大小展示都能走参考文件那条现成链路，不必为产出再造一套。
 */
export interface ToolArtifact extends ReferenceMeta {
  /** 上游临时地址（可能过期）；UI 与后续生图优先使用，失效后回退本地文件。 */
  url?: string
  /** 媒体原始尺寸，供 UI 标注；非媒体不填。 */
  width?: number
  height?: number
}

/**
 * Tool 定义是一个工厂函数：注册时由 ToolManager 传入 ctx（能力），返回可执行 Tool。
 * 能力在构造时绑定（依赖注入），循环调用 run 时无需再传 ctx。
 */
export type ToolFactory = (ctx: ToolRunContext) => Tool

// —— ToolManager 对外 Service ——

/** ToolManager 提供给循环的注册表视图。 */
export interface ToolRegistry {
  /** 返回所有 active（enabled=true）工具，按 discover 顺序。 */
  list(): Tool[]
  /** 按名查找；不存在返回 undefined。 */
  get(name: string): Tool | undefined
  /** 查询某个工具是否被用户标记为 favorite。 */
  isFavorite(name: string): boolean
  /**
   * 按会话取一套工具实例：会话派生能力（沙箱根、暂存目录、读保护、skill 归属）在构建时绑定。
   *
   * 顶层 list/get 返回的是「元信息实例」（无会话派生能力，仅供 catalog 与 prompt 读取名称参数）；
   * 一次 run 必须走本方法取执行用的实例，否则后台运行会漂移到用户当前切到的会话。
   */
  forSession(sessionId: string): Promise<ToolRegistry>
}

/** ToolManager 提供给 HTTP API 的只读 catalog 视图（含全部已发现工具，不论启用与否）。 */
export interface ToolCatalogItem {
  name: string
  /** 面向用户的短名称；UI 展示用，与 name 一一对应。 */
  uiName: string
  description: string
  parameters: Record<string, unknown>
  /** 生效的启用状态（框架约束 + 用户配置合并后）。 */
  enabled: boolean
  /** 生效的 favorite（框架约束 + 用户配置合并后）。 */
  favorite: boolean
  /** 用户能否禁用。 */
  disableable: boolean
  /** 用户能否修改 favorite。 */
  favoriteEditable: boolean
}

export interface ToolCatalog {
  /** 返回所有已发现工具的 catalog 条目（含禁用项，供 UI 重新启用）。 */
  list(): ToolCatalogItem[]
  /** 按名查找；不存在返回 undefined。 */
  get(name: string): ToolCatalogItem | undefined
}

/** ToolManager 管理接口：供 HTTP 层热更新用户配置。 */
export interface ToolManager {
  /** 应用新的用户配置；框架级约束（disableable/favoriteEditable/fixedFavorite）不受影响。 */
  reload(settings: ToolSettings): void
}

export const TOOL_REGISTRY_SERVICE_NAME = 'toolRegistry'
export const TOOL_CATALOG_SERVICE_NAME = 'toolCatalog'
export const TOOL_MANAGER_SERVICE_NAME = 'toolManager'

/** 目录浏览元工具名。 */
export const QUERY_CAPABILITIES_TOOL_NAME = 'query_capabilities'

/** 执行器委托工具名。 */
export const DISPATCH_AGENT_TOOL_NAME = 'dispatch_agent'

/** skill 展开元工具名。 */
export const LOAD_SKILL_TOOL_NAME = 'load_skill'

/** tool/result.data 中「本会话激活的工具名数组」的约定键；发现投影据此识别。 */
export const DISCOVERED_TOOLS_DATA_KEY = 'discoveredTools'

/**
 * tool/result.data 中「本轮产出的文件清单」的约定键（值为 ToolArtifact[]）。
 * 任何工具都可以用它上报产出；UI 不关心是哪个工具产出的，只按轮收集展示。
 */
export const ARTIFACTS_DATA_KEY = 'artifacts'

/**
 * tool/result.data 中「供 execute_code 沙箱消费的结构化结果」的约定键。
 * 同一工具的两种视图：普通调用看 content（人类可读文本），PTC 调用优先返回 structured（机器可处理的对象/数组，免解析）。
 * 未提供 structured 的工具，PTC 里仍返回 content 字符串（向后兼容）。
 */
export const STRUCTURED_DATA_KEY = 'structured'

// —— tools.json 配置形状 ——

/** 单个工具的持久化配置。 */
export interface ToolSettingsEntry {
  enabled: boolean
  favorite: boolean
}

export type ToolSettings = Record<string, ToolSettingsEntry>

// —— search.json 配置形状 ——

/** 搜索 provider；v1 只 DeepSeek（复用模型厂商密钥），新增 provider 在此扩展并加适配器。 */
export const SEARCH_PROVIDERS = ['deepseek'] as const
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number]

export function isSearchProvider(value: unknown): value is SearchProvider {
  return typeof value === 'string' && SEARCH_PROVIDERS.includes(value as SearchProvider)
}

/**
 * 搜索配置：settings/search.json 的共享形状。
 * 密钥只存环境变量名（apiKeyEnv），运行时 process.env[apiKeyEnv] 解析，不落明文（同 Vendor.apiKeyEnv）。
 */
export interface SearchConfig {
  provider: SearchProvider
  /** 搜索 API 基址（如 https://api.deepseek.com/v1）；端点为 {baseURL}/tools/search。 */
  baseURL: string
  /** 环境变量名（不是值），如 "DEEPSEEK_API_KEY"；DeepSeek 搜索与聊天共用同一把 key。 */
  apiKeyEnv: string
}
