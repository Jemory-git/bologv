/**
 * 循环（loop）的类型词汇与对外契约。
 *
 * 循环是「如何编排模型请求与工具调用」的策略层：ReAct、plan-and-execute 只是同一契约下的
 * 不同实现，共用会话、工具、模型、检查点与模型事件投影；调用执行策略由各循环选择。
 *
 * 循环以插件形式注册进 LoopRegistry，再由组合根按 agent 声明的 LoopKind 取用，
 * 因此新增一种编排范式 = 新增一个 loop 插件，不触碰共享层，也不与其它循环抢服务名。
 */

import type { Disposer } from '@pkg/cordis'
import type { ChatContentPart } from '@pkg/models/language/types.ts'
import type { ReferenceMeta } from '@pkg/session'
import type { Tool, ToolActivity, ToolProgress } from '@pkg/tools/types.ts'

// —— 输入与注入 ——

/**
 * 一次运行的输入：用户发言、从另一个 agent 接手，或授权暂停任务继续。
 * resume 只记录 run/resumed，不伪造用户消息。
 *
 * 接手指不带用户文本——不伪造用户消息（与「中止通知不冒充 assistant 回复」同一条纪律）。
 * 接手方在自己的轮开头记录 agent/handoff 事件，作为本轮的锚点。
 */
export type AgentInput =
  | { kind: 'user'; text: string; references?: readonly ReferenceMeta[] }
  | { kind: 'handoff'; from: string; to: string; reason?: string }
  | { kind: 'resume' }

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
 * PAE 当前计划的瞬时进度。计划定义与完整状态仍在会话 JSONL 中，
 * 这里只携带运行态和 prompt 共同需要的当前快照。
 */
export interface PlanProgress {
  planId: string
  doneCount: number
  totalCount: number
  /** 当前进行中项在计划中的序号（从 1 开始）；没有进行中项时缺省。 */
  currentIndex?: number
  currentItemId?: string
  currentTitle?: string
}

/** PAE 请求附带的计划事实；currentGoal 只给模型，不进入 UI 运行态。 */
export interface PromptPlanContext extends PlanProgress {
  currentGoal?: string
}

/**
 * System prompt 构建器：由组合根注入，返回 static / dynamic 两部分；未注入则不产生 system 消息。
 * 两部分分开返回，为未来调整 dynamic 的摆放位置（如移到历史之后）留接缝。
 * 入参给「本次请求已下发的工具」「全部已启用工具」与请求次数上限。
 * 「本次能不能调工具」只由 callable 表达——不另传收尾标志：循环随时可能收紧可调用边界，
 * 一旦 prompt 自己按步数推断，就会出现「允许调但没有工具定义」。
 */
export type SystemPromptBuilder = (input: {
  callable: readonly Callable[]
  catalog: readonly Tool[]
  maxSteps: number
  /** 本轮剩余请求数（含本次）；由循环按当前步计算，prompt 用它提醒模型收尾。 */
  remainingSteps: number
  plan?: PromptPlanContext
}) => {
  static: string
  dynamic: string
}

// —— 契约 ——

/**
 * 模型侧可调用能力的公共形状：工具与编排动作在下发时是同一件事，
 * 差别只在循环如何解释它们的执行结果。
 */
export interface Callable {
  name: string
  uiName: string
  description: string
  parameters: Record<string, unknown>
}

/**
 * 编排动作：与工具同样下发、同样以 tool_call 发起，由循环解释其结局。
 * result 作为普通工具结果回灌；handoff 在结果落盘后终止本轮。
 * 动作不注册进工具表，不受禁用 / 收藏 / 发现机制支配。
 */
export type AgentAction = Callable & {
  /** 是否必须独占一个调用批次；移交等终止动作应置为 true。 */
  exclusive?: boolean
  run(args: Record<string, unknown>): Promise<ActionOutcome> | ActionOutcome
}

/** 动作结局：普通结果继续推理，移交结束当前 agent 的这一轮。 */
export type ActionOutcome =
  | { kind: 'result'; ok?: boolean; content: string; data?: Record<string, unknown> }
  | { kind: 'handoff'; to: string; content: string; reason?: string }

/** 一次 run 的结局：正常完成、预算暂停等待授权，或移交给另一个 agent。 */
export type LoopOutcome =
  | { kind: 'done'; content: string }
  | { kind: 'paused'; content: string }
  | { kind: 'handoff'; to: string; content: string; reason?: string }

export const RUN_PAUSED_NOTICE = '本轮请求次数已用完，已执行的操作和结果均已保存；点击「继续」可接着运行。'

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
  /**
   * 本轮执行的 agent：由编排层解析后显式传入，循环不得自行推断。
   * 接手轮的事件要等本轮开头才写入日志，循环自己回查会读到上一个 agent。
   */
  agentId: string
  modelRef: string
  /** 一次用户授权的请求数上限；最后一步的调用真实执行并落盘，随后暂停等待继续。 */
  maxSteps: number
  buildSystemPrompt?: SystemPromptBuilder
  /**
   * 本轮可用的编排动作；由编排层按当前 agent 现算。
   * 缺席表示本轮不支持动作（例如 dispatch 产生的子会话，v1 不允许移交）。
   */
  actions?: readonly AgentAction[]
}

/** 循环服务契约：run 完成一轮，返回结局。不同编排范式共用这一形状。 */
export interface LoopService {
  run(input: AgentInput, context: LoopRunContext): Promise<LoopOutcome>
}

/** 循环类型：注册表的键，也是 agent 声明「用哪种编排」的标识。 */
export type LoopKind = 'react' | 'plan-and-execute'

/** ReAct 循环的 kind。 */
export const RA_LOOP_KIND: LoopKind = 'react'
/** plan-and-execute 循环的 kind。 */
export const PAE_LOOP_KIND: LoopKind = 'plan-and-execute'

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
 * 一个在跑工具的瞬时状态。
 *
 * 同一步模型可能并行发起多个工具调用，运行态用数组承载全部在跑工具，按 callId 合并更新、
 * 互不覆盖——单对象最后写入者胜出会让 UI 在多个工具间抖动、已耗时反复归零。
 */
export interface RunToolStatus {
  callId: string
  name: string
  /** 面向用户的短名，由循环从 Tool 上取，UI 不再回查工具表。 */
  uiName: string
  /** 挂起等待用户审批（窄审批）：工具尚未执行，UI 据此显示等待徽标。 */
  awaiting?: boolean
  /** 工具自报的细分动作；缺省表示尚未自报。 */
  activity?: ToolActivity
  detail?: string
  /**
   * 该工具自身的进度，与其它工具独立。ratio 只在同一 activity 内有意义：
   * 多阶段工具（下载→解压→校验）每阶段各自从 0 开始，UI 不得假设全程单调递增；
   * 完成与否以工具返回为准，不看 ratio。
   */
  progress?: ToolProgress
}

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
  /** phase === 'tool' 时的在跑工具集合（并行时多个，按调用顺序）；其余阶段为空数组。 */
  tools: RunToolStatus[]
  /**
   * PAE 当前计划的瞬时进度，叠加在 phase 之上；完整计划由会话事件投影。
   * ReAct 循环不填这个字段。
   */
  plan?: PlanProgress
}

/**
 * 生产端补丁：会话、轮次、步号由运行态服务补全。
 * tool 按 callId 合并进在跑工具集合，phase 切离 'tool' 时集合自动清空——
 * 生产者只关心自己这一个工具的状态，不必拼装全量数组。
 */
export interface RunStatusPatch {
  phase: RunPhase
  tool?: {
    callId: string
    name: string
    uiName: string
    /** 挂起等待用户审批；语义见 RunToolStatus.awaiting。 */
    awaiting?: boolean
    activity?: ToolActivity
    detail?: string
    progress?: ToolProgress
  }
  plan?: RunStatus['plan']
}

/** 一次运行的句柄：状态更新与收尾都收敛在这里，调用方不自己拼快照。 */
export interface RunHandle {
  /** 本轮的取消信号：abort() 触发；循环、LLM 请求与工具共用同一个信号。 */
  readonly signal: AbortSignal
  /** 覆盖当前状态并广播；生产者只给本步事实，全量快照由运行态服务拼装。 */
  update(step: number, patch: RunStatusPatch): void
  /** 收尾：广播 idle 快照并释放该会话的运行态。幂等。 */
  end(): void
}

/** 运行态服务：持有每个会话「此刻在做什么」，是状态快照的唯一来源。 */
export interface Runs {
  begin(input: { sessionId: string; turn: number }): RunHandle
  /** 该会话正在运行时的快照；空闲、或刚 begin 尚未发出首个快照时为 undefined。 */
  current(sessionId: string): RunStatus | undefined
  /** 请求取消该会话本轮；没有在跑返回 false。循环在安全点感知并记 run/aborted。 */
  abort(sessionId: string): boolean
}

export const RUNS_SERVICE_NAME = 'runs'
