/**
 * 循环（loop）的类型词汇与对外契约。
 *
 * 循环是「如何编排模型请求与工具调用」的策略层：ReAct、plan-execute 只是同一契约下的
 * 不同实现，共用会话、工具、模型、检查点这些共享层。投影也归各循环自己所有——
 * 同一份事件日志，不同循环可投影成不同形状的模型上下文。
 *
 * 循环以插件形式注册进 LoopRegistry，再由组合根按 agent 声明的 LoopKind 取用，
 * 因此新增一种编排范式 = 新增一个 loop 插件，不触碰共享层，也不与其它循环抢服务名。
 */

import type { Disposer } from '@pkg/cordis'
import type { ChatContentPart } from '@pkg/models/language/types.ts'
import type { ReferenceMeta } from '@pkg/session'
import type { Tool, ToolActivity, ToolProgress } from '@pkg/tools/types.ts'

// —— 输入与注入 ——

/** 一次用户输入：文本可以为空，但文本与引用不能同时为空。 */
export interface AgentInput {
  text: string
  references?: readonly ReferenceMeta[]
}

/**
 * 图片多模态片段表：键是**模型实际读取路径**（referenceWorkPath，快照优先），不是用户原始 path。
 * 以快照路径为键才能让「锚点里的路径」与「内嵌的字节」一一对应——同一原文件被改后重新引用
 * 会产生新快照，两条消息各自内嵌自己那一版，历史不串味。读取失败的图片不内嵌。
 */
export type ImageEmbedParts = ReadonlyMap<string, ChatContentPart>

/**
 * 图片内嵌提供者：把历史里的图片引用（capable 模型）从快照读成多模态片段。
 * 文档不内嵌，由模型调工具读取。由组合根注入；未注入则全走路径 + 工具路线。
 */
export type ImageEmbedResolver = (
  references: readonly ReferenceMeta[],
  modelRef: string,
) => Promise<ImageEmbedParts>

/**
 * System prompt 构建器：由组合根注入，返回 static / dynamic 两部分；未注入则不产生 system 消息。
 * 两部分分开返回，为未来调整 dynamic 的摆放位置（如移到历史之后）留接缝。
 * 入参同时给「本轮已下发的工具」「全部已启用工具」、请求次数上限与剩余次数，
 * 供 prompt 声明可调用边界、预算进度与收尾要求——预算状态每请求变化，归 dynamic。
 */
export type SystemPromptBuilder = (input: {
  callable: readonly Tool[]
  catalog: readonly Tool[]
  maxSteps: number
  /** 本轮剩余请求次数（含本次）；1 表示这是最后一次请求，不提供任何工具。 */
  remainingSteps: number
}) => {
  static: string
  dynamic: string
}

// —— 契约 ——

/**
 * 一次运行的 agent 策略：无状态循环由它接收 agent 的 prompt 与步数上限。
 * 循环实例按 kind 单例，因此随 agent 变化的东西必须逐次传入，不能绑在插件上。
 */
export interface LoopRunContext {
  /**
   * 本轮的会话 id。循环与工具都以此为准，不得再读「当前活跃会话」——
   * 后台运行期间用户可能已切到别的会话。
   */
  sessionId: string
  modelRef: string
  /** 单轮请求次数上限；最后一次请求不提供工具，只用来输出答复。 */
  maxSteps: number
  buildSystemPrompt?: SystemPromptBuilder
}

/** 循环服务契约：run 完成一轮，返回本轮最终文本。不同编排范式共用这一形状。 */
export interface LoopService {
  run(input: AgentInput, context: LoopRunContext): Promise<string>
}

/** 循环类型：注册表的键，也是 agent 声明「用哪种编排」的标识。 */
export type LoopKind = 'react' | 'plan-execute'

/** ReAct 循环的 kind。 */
export const RA_LOOP_KIND: LoopKind = 'react'
/** plan-execute 循环的 kind。 */
export const PE_LOOP_KIND: LoopKind = 'plan-execute'

/**
 * 循环注册表：每种编排范式注册一个实例，组合根按 kind 取用。
 * register 返回 disposer，插件停用时自动摘除，避免表里残留已卸载实例。
 */
export interface LoopRegistry {
  register(kind: LoopKind, loop: LoopService): Disposer
  get(kind: LoopKind): LoopService | undefined
  has(kind: LoopKind): boolean
  list(): LoopKind[]
}

export const LOOP_REGISTRY_SERVICE_NAME = 'loopRegistry'

// —— 运行态（瞬时状态，不进会话日志） ——

/**
 * 框架级阶段：只有循环知道自己在等谁。
 * 「在下载 / 在解压」这类细分动作由工具自报——循环不认识具体工具，
 * 一旦由循环判断工具内部在做什么，它立刻退化成认识所有工具的上帝对象。
 *
 * 动作与进度的词汇（ToolActivity / ToolProgress）定义在 tools 域：
 * 那是 ToolExecution 契约的一部分，而本包依赖 tools，反向引用会成环。
 */
export type RunPhase = 'idle' | 'thinking' | 'tool'

/**
 * 一次运行的状态快照。
 *
 * 广播的是全量快照而非增量：IPC 广播无队列无确认、多窗口、刷新即丢，
 * 增量流会让 UI 卡在中间态；快照覆盖天然幂等，重复收到也无副作用。
 */
export interface RunStatus {
  sessionId: string
  turn: number
  /** 工具执行期沿用发起该工具的那一步。 */
  step: number
  phase: RunPhase
  /** phase === 'tool' 时填充；activity 缺省表示工具尚未自报细分动作。 */
  tool?: {
    callId: string
    name: string
    /** 面向用户的短名，由循环从 Tool 上取，UI 不再回查工具表。 */
    uiName: string
    activity?: ToolActivity
    detail?: string
  }
  /**
   * 当前动作的进度。ratio 只在同一 activity 内有意义：多阶段工具（下载→解压→校验）
   * 每阶段各自从 0 开始，UI 不得假设全程单调递增；完成与否以工具返回为准，不看 ratio。
   */
  progress?: ToolProgress
  /** 当前阶段的起始时间，UI 用来显示已耗时。 */
  since: number
}

/** 生产端补丁：会话、轮次、步号与阶段起点由运行态服务补全。 */
export interface RunStatusPatch {
  phase: RunPhase
  tool?: RunStatus['tool']
  progress?: ToolProgress
}

/** 一次运行的句柄：状态更新与收尾都收敛在这里，调用方不自己拼快照。 */
export interface RunHandle {
  /** 本轮的取消信号：abort() 触发；循环、LLM 请求与工具共用同一个信号。 */
  readonly signal: AbortSignal
  /** 覆盖当前状态并广播；与上一状态同阶段同动作时沿用原 since，阶段或动作切换即重新计时。 */
  update(step: number, patch: RunStatusPatch): void
  /** 收尾：广播 idle 快照并释放该会话的运行态。幂等。 */
  end(): void
}

/** 运行态服务：持有每个会话「此刻在做什么」，是状态快照的唯一来源。 */
export interface Runs {
  begin(input: { sessionId: string; turn: number }): RunHandle
  /** 该会话正在运行时的快照；空闲、或刚 begin 尚未发出首个快照时为 undefined。 */
  current(sessionId: string): RunStatus | undefined
  /** 该会话是否有一轮在跑（begin 到 end 之间，与是否已发出快照无关）。 */
  isRunning(sessionId: string): boolean
  /** 请求取消该会话本轮；没有在跑返回 false。循环在安全点感知并记 run/aborted。 */
  abort(sessionId: string): boolean
}

export const RUNS_SERVICE_NAME = 'runs'
