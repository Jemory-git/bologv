/**
 * 会话能力接缝的 Service Definition，外加存储与检查点两份契约。
 *
 * 关键不变量：模型可见 ⟺ 已记录。会话只有事件日志这一份事实源，
 * 发往模型的消息由循环自身的历史投影从日志投影而来；本包只负责记录事实。
 *
 * 多会话架构：Session 是纯工厂产物（不走 ctx.provide），
 * SessionManager 是唯一挂进 Cordis 的服务，负责按 id 产生 / 缓存 / 切换活跃会话。
 */

import type { ModelCallLogs, ScopedLog } from '@pkg/log/types.ts'
import type { ProviderState } from '@pkg/models/language/types.ts'
import type { SandboxLevel, SandboxMode, SandboxSettings } from '@pkg/sandbox/types.ts'
import type { ReferenceMeta } from './references.ts'

/**
 * 事件身份：会话与位置，由会话服务分配。同一 (sessionId, seq) 全局唯一。
 */
export interface SessionEventEnvelope {
  sessionId: string
  seq: number
  ts: number
}

/**
 * 事件载荷：发生了什么。
 * 判别字段 type 决定其余字段，新增事件类型只需在这里加一支。
 */
export type SessionPayload =
  | {
      type: 'user/message'
      text: string
      /** 本轮随消息提交的参考文件；没有引用时省略。 */
      references?: ReferenceMeta[]
    }
  | HandoffPayload
  | ModelPayload
  | RunPayload
  | PlanPayload
  | ApprovalPayload

/**
 * 移交事实：上一轮末尾由 handoff 动作发起，由接手方的循环在本轮开头记录。
 *
 * 与 user/message 同性质——轮开场事实，不带 step；不进模型历史投影：
 * 接手的模型靠完整历史与自己的 persona 判断前情，不依赖一条「通知」。
 * 移交链 = origin（meta.agentId）+ 按 seq 顺序的全部 to。
 */
type HandoffPayload = {
  type: 'agent/handoff'
  /** 交出方 agent。 */
  from: string
  /** 接手方 agent。 */
  to: string
  /** 交接原因，来自 handoff 动作的参数；只给界面，不进模型历史。 */
  reason?: string
}

/**
 * 思考摘要：全文单独落在会话目录的 reasoning/ 下，事件里只保留展示所需的最小信息。
 * 思考是给人看的过程记录，不属于模型可见历史（模型侧由 providerState 负责回传）。
 */
export interface ReasoningMeta {
  /** 全文字符数。 */
  chars: number
  /** 首个非空行，截断后用于折叠行摘要。 */
  preview: string
}

/**
 * 这条 assistant 文本在本轮对话里的语义：交付给用户的答复，还是过程旁白。
 * 由产生它的循环在落盘时声明。
 *
 * answer  —— 交付给用户的答复：ReAct 的收尾文本、PAE 的直接答复与最终交付
 * process —— 过程文本：调用前的说明等非交付文本
 *
 * UI 与历史投影据此判定答案，不再靠「轮内最后一个无工具调用的 step」这类位置推断——
 * 位置假设对一种循环成立、换一种循环就失准，还难以测试。
 */
export type AssistantTextRole = 'answer' | 'process'

/** 一次模型请求产生的事件：回复、工具调用与回灌结果，都带该请求的步号（从 1 开始）。 */
type ModelPayload = { step: number } & (
  | {
      type: 'assistant/message'
      text: string
      /** 该文本的语义。必填：产生方最清楚它是不是答复，缺省值只会把判定推回给消费方。 */
      textRole: AssistantTextRole
      /** 思考摘要；全文按 turn/step 存于 reasoning/ 目录，按需读取。 */
      reasoning?: ReasoningMeta
      /** 推理信封：原样持久化，投影原样回传；工具轮可为空文本仅携带信封。 */
      providerState?: ProviderState
    }
  | { type: 'tool/call'; callId: string; name: string; args: Record<string, unknown> }
  | {
      type: 'tool/result'
      callId: string
      name: string
      ok: boolean
      content: string
      data?: Record<string, unknown>
      /**
       * 本次工具执行耗时（毫秒），由循环在调用处实测。
       *
       * 不能靠 result.ts − call.ts 推导：并行执行时全部调用先落库、结果在批次末统一回写，
       * 两者之差对每个工具都等于整批墙钟时间，而非各自的执行时长。
       */
      durationMs?: number
      /** 送审门放行时刻的保护快照；仅经 gate 且判为危险的调用携带。 */
      protection?: ProtectionSnapshot
    }
)

/**
 * 循环运行控制：用户中止、预算暂停与继续授权。
 * paused 只发生在当前工具批次真实执行并落盘之后；resumed 是轮开场事实。
 * 这些通知不冒充 assistant 回复，也不进入模型历史投影。
 */
type RunPayload =
  | {
      type: 'run/aborted'
      step: number
      reason: 'user-abort'
      text: string
    }
  | {
      type: 'run/paused'
      /** 本轮最后一次模型请求的步号；其工具批次已真实执行并落盘。 */
      step: number
      text: string
    }
  | {
      /** 用户授权下一轮请求；轮开场事实，不伪造 user/message。 */
      type: 'run/resumed'
    }

/**
 * 计划编排事实：计划创建、项状态迁移与整体中止。
 *
 * planId 让计划成为跨轮的一等状态：同一计划可在后续轮次继续推进，会话也能保留多份计划。
 * 与 ModelPayload 不同，PlanPayload 不参与模型历史投影，只描述循环自身的编排行为。
 * plan/created 与 plan/revised 直接来自模型请求，所以携带该请求的 step 与思考摘要；
 * 其余状态事件不带 step。
 */
export type PlanPayload =
  | {
      type: 'plan/created'
      planId: string
      /** 创建计划的模型请求在本轮的步号；读取思考全文时需要它定位 reasoning/<turn>-<step>.txt。 */
      step: number
      items: { id: string; title: string; goal: string; dependencies: readonly string[] }[]
      /** 创建计划时的思考摘要；全文按需读取。 */
      reasoning?: ReasoningMeta
    }
  | {
      type: 'plan/revised'
      planId: string
      /** 修订计划的模型请求步号。 */
      step: number
      /** 修订后的完整计划定义；未受影响的项由投影保留原状态。 */
      items: { id: string; title: string; goal: string; dependencies: readonly string[] }[]
      /** 本次明确失效并回到 pending 的项，包含被修改项及其下游。 */
      invalidatedItemIds: string[]
      /** 修订原因，供模型结果与修订历史展示。 */
      reason: string
      reasoning?: ReasoningMeta
    }
  | {
      type: 'plan/item-started'
      planId: string
      itemId: string
    }
  | {
      type: 'plan/item-paused'
      planId: string
      itemId: string
    }
  | {
      type: 'plan/item-resumed'
      planId: string
      itemId: string
    }
  | {
      type: 'plan/item-finished'
      planId: string
      itemId: string
      status: 'done' | 'failed'
      /** 仅 done 项有值：该项的结论文本。 */
      conclusion?: string
      reason?: string
    }
  | {
      type: 'plan/aborted'
      planId: string
      reason: 'dependency-failed' | 'deadlock' | 'budget-exhausted' | 'user-abort'
      text: string
    }

/**
 * 保护快照：gate 放行/送审时刻的沙箱等级、档位与审批策略。
 * 随执行事实落盘（tool/result / approval/requested），事后可追溯
 * 「这次执行为什么送审/放行」；不进模型历史投影。
 */
export interface ProtectionSnapshot {
  sandboxLevel: SandboxLevel
  mode: SandboxMode
  policy: NonNullable<SandboxSettings['approvalPolicy']>
}

/**
 * 审批事实：窄审批门的请求与结算，step 是发起调用的那次模型请求步号。
 * 不进模型可见历史——拒绝时经 tool/result（ok:false）回灌；审批过程本身是给人看的
 * 编排记录，UI 据此渲染审批卡（与 run/aborted 同性质）。
 */
export type ApprovalPayload = { step: number } & (
  | {
      type: 'approval/requested'
      requestId: string
      callId: string
      name: string
      uiName: string
      args: Record<string, unknown>
      /** 分类器给出的风险短语（中文，审批卡展示）。 */
      risk: string
      /** 送审时刻的保护快照。旧记录无此字段。 */
      protection?: ProtectionSnapshot
    }
  | {
      type: 'approval/decided'
      requestId: string
      callId: string
      decision: 'allow' | 'deny'
      /** abort = 用户取消或插件停用，按拒绝结算（不是用户显式裁决）。 */
      scope: 'once' | 'session' | 'abort'
    }
)

/**
 * append 的输入 = 轮次 + 载荷。
 *
 * turn 由知道「这是一次运行」的一方（循环插件）分配后传入：一轮 = 一次 loop.run。
 * step 只属于模型请求产生的事件，标明它是轮内第几次请求；用户输入开启一轮，但不在任何请求之内。
 * 会话层不推断轮次与步骤，只保证 (sessionId, seq) 唯一。
 */
export type SessionInput = { turn: number } & SessionPayload

/** 事件事实源 = 身份 + 输入。 */
export type SessionEvent = SessionEventEnvelope & SessionInput

/**
 * 单会话实例：事件内存视图 + 串行 flush 链。
 * 一个实例绑定一个 sessionId 与一个 SessionStore。
 */
export interface Session {
  /** 所属会话 id；构造时写入，对外只读。 */
  readonly id: string
  /** 追加一条事件并返回完整记录（含会话身份）；turn 由调用方随输入给出。此时尚未落盘。 */
  append(input: SessionInput): SessionEvent
  /** 只读视图；调用方不得修改。 */
  events(): readonly SessionEvent[]
  /** 把积压事件写入存储；返回本次是否真的产生了写入（无积压时为 false）。 */
  flush(): Promise<boolean>
  /** 关闭实例：先写入积压事件，再释放底层 store；幂等。 */
  close(): Promise<void>
}

/**
 * 存储 Provider：三个方法即可。
 * 换文件 / 换 SQLite / 换远端都只替换这一层，会话服务与编排循环不受影响。
 */
export interface SessionStore {
  /** 读取全部历史事件；没有历史时返回空数组。调用即取得写者身份。 */
  load(): Promise<SessionEvent[]>
  /** 追加一批事件；调用方保证 seq 已分配且单调递增。 */
  append(events: readonly SessionEvent[]): Promise<void>
  /** 释放资源（例如写者锁）。实现必须可重复调用。 */
  close(): Promise<void>
}

/**
 * 会话摘要的原始事实：只描述「日志里有什么」，不含展示文案规则。
 * 标题回退、截断等展示决策由路由层负责。
 */
export interface SessionFacts {
  id: string
  /** 创建时的 agent；会话身份的一部分，移交后不变。 */
  originAgentId: string
  /** 当前 agent：origin，或最后一次移交的接收方（由事件日志推导）。 */
  currentAgentId: string
  /** 所属项目 id；会话身份的一部分，创建时确定，之后不变。 */
  projectId: string
  /** 父会话 id；顶层会话为 null。子会话不进会话列表，只供下钻与级联删除。 */
  parentId: string | null
  /** meta.json 中的用户标题；未重命名为 null。 */
  title: string | null
  /** 首条用户消息原文；没有用户消息时为 null。 */
  firstUserText: string | null
  /** 最后一条消息原文；没有消息时为空串。 */
  lastPreview: string
  /** 最后一条事件的时间（epoch ms）；无事件为 0。 */
  lastActive: number
}

/**
 * 会话管理器：唯一挂进 Cordis 的会话服务。
 *
 * 两类访问明确分开：
 *   - 摘要 / 历史读取：只读，不创建实例、不持锁（summarize / readEvents）
 *   - 运行时：按需加载实例，并维护 per-session 单飞锁（switchActive / beginRun / finishRun）
 *
 * 空闲实例会被回收（flush + close），运行中的实例保留到本轮结束。
 */
export interface SessionManager {
  /**
   * 按 id 取已加载的会话实例；未加载时抛错。
   *
   * 会话身份一律按 id 传递：后台运行期间用户可能切走，不存在「读当前会话」的入口。
   */
  sessionOf(id: string): Session
  /** 磁盘上所有会话 id（扫描 sessions 目录，合并已创建未落盘的实例）。 */
  list(): Promise<string[]>
  /** 只读摘要：有驻留实例时读内存事件，否则直接读日志。 */
  summarize(id: string): Promise<SessionFacts>
  /** 只读事件：有驻留实例时返回内存视图，否则直接读日志（不创建实例、不持锁）。 */
  readEvents(id: string): Promise<readonly SessionEvent[]>
  /** 会话在磁盘上的根目录（<sessionsRoot>/<id>）；用于「在文件管理器中打开」。 */
  dirOf(id: string): string
  /** 创建新会话：生成唯一 id，并绑定起始 agent 与项目；opts.parentId 标记 dispatch 产生的子会话。 */
  create(agentId: string, projectId: string, opts?: { parentId?: string }): Promise<{ id: string; session: Session }>
  /**
   * 读取会话当前 agent：最后一条 agent/handoff 的接收方，没有移交时回退创建时的 agent。
   * 移交后「会话绑定的 agent」不再是创建事实，因此身份一律以此为准。
   */
  currentAgentId(id: string): Promise<string>
  /** 读取会话所属项目 id；meta 缺失或损坏视为数据损坏并抛错（与 currentAgentId 对称）。 */
  getProjectId(id: string): Promise<string>
  /** 读取会话的父会话 id；顶层会话返回 null。meta 缺失或损坏视为数据损坏并抛错。 */
  getParentId(id: string): Promise<string | null>
  /**
   * 列出属于指定项目的会话 id。
   *
   * meta 不可读的会话无法判定归属，跳过而不抛错——单条坏数据不应阻断批量操作。
   */
  listProjectSessions(projectId: string): Promise<string[]>
  /**
   * 确保会话暂存目录存在，返回其绝对路径（<scratchRoot>/<id>）。
   *
   * 暂存目录是模型可写、与用户项目目录隔离的区域：中间产物、临时脚本落这里，
   * 不污染仓库；删除会话时一并清理对应子目录。按需创建，未使用过就没有空目录。
   */
  ensureScratchDir(id: string): Promise<string>
  /**
   * 取本会话一次模型调用的两路日志句柄，与事件日志 v1.jsonl 同目录（NDJSON）：
   *   - http.log  作用域 'http'：fetch 层记录的 method / url / 耗时 / 20 字符预览
   *   - model.log 作用域 'model'：分发器记录的请求 body 与解码结果（base64 折叠）
   * 日志插件未启用时返回 no-op 句柄——模型调用照常进行，只是不记日志，不回退到全局 app.log。
   */
  modelCallLogs(id: string): ModelCallLogs
  /**
   * 保存一步的思考全文（<sessionsRoot>/<id>/reasoning/<turn>-<step>.txt），返回展示摘要。
   *
   * 全文可能很长，不能进 JSONL：事件只带 ReasoningMeta，UI 展开时按事件 seq 读取。
   */
  saveReasoning(session: Session, turn: number, step: number, text: string): Promise<ReasoningMeta>
  /** 按事件 seq 读取思考全文；事件不存在、不是带思考的 assistant 消息或文件缺失时返回 null。 */
  readReasoning(id: string, seq: number): Promise<string | null>
  /** 读取用户设置的标题（meta.json）；未重命名时返回 null。 */
  getTitle(id: string): Promise<string | null>
  /** 重命名会话：标题写入 meta.json，不影响事件日志。 */
  rename(id: string, title: string): Promise<void>
  /** 删除会话：flush + 关闭存储 + 移除目录；不存在时幂等。 */
  remove(id: string): Promise<void>
  /** 切换活跃会话：加载目标实例，并释放上一个空闲实例。 */
  switchActive(id: string): Promise<void>
  /** 开始运行：加载实例并置为运行中；该会话已在运行时返回 false。 */
  beginRun(id: string): Promise<boolean>
  /** 结束运行：清除标记；非活跃会话立即释放（flush + close + 移出缓存）。 */
  finishRun(id: string): Promise<void>
  /** 查询某会话是否正在运行（per-session 单飞锁）。 */
  isRunning(id: string): boolean
}

/**
 * 检查点策略的接缝。
 * 存储只负责「怎么写」，策略负责「什么时候必须写完」。
 *
 * 调用点由「不变量」决定，而不是由「位置」决定——只在这三处要求事实可靠：
 *   request-context  模型即将依据的历史（崩溃后不能拿残缺历史重放）
 *   tool-outcome     工具结果与产物（花钱或有 effect，不可重放）
 *   plan-created     规划已产出（后续执行依赖这份计划，崩溃后不能丢）
 *   turn-finished    本轮收尾（不能让人看到停在半步的对话）
 * 用户输入不在此列：进日志前它是客户端状态，失败时由 UI 保留草稿。
 */
export type CheckpointReason = 'request-context' | 'tool-outcome' | 'plan-created' | 'turn-finished'

export interface CheckpointService {
  /** 保证该会话此前事件已落盘；无积压时不产生写入与广播。 */
  commit(session: Session, reason: CheckpointReason): Promise<void>
}

export const SESSION_MANAGER_SERVICE_NAME = 'sessionManager'
export const CHECKPOINT_SERVICE_NAME = 'checkpoint'
