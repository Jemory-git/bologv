/**
 * 会话能力接缝的 Service Definition，外加存储与检查点两份契约。
 *
 * 关键不变量：模型可见 ⟺ 已记录。会话只有事件日志这一份事实源，
 * 发往模型的消息由循环自身的历史投影从日志投影而来；本包只负责记录事实。
 *
 * 多会话架构：Session 是纯工厂产物（不走 ctx.provide），
 * SessionManager 是唯一挂进 Cordis 的服务，负责按 id 产生 / 缓存 / 切换活跃会话。
 */

/**
 * 默认项目 id：固定值，不可删除。未选项目就新建的会话归它。
 * 与 service/storage/projects.ts 同源——这里是唯一常量定义处，storage 从本包引入。
 */
export const DEFAULT_PROJECT_ID = 'default'

import type { ProviderState } from '@pkg/models/language/types.ts'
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
  | ModelPayload
  | RunPayload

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

/** 一次模型请求产生的事件：回复、工具调用与回灌结果，都带该请求的步号（从 1 开始）。 */
type ModelPayload = { step: number } & (
  | {
      type: 'assistant/message'
      text: string
      /** 思考摘要；全文按 turn/step 存于 reasoning/ 目录，按需读取。 */
      reasoning?: ReasoningMeta
      /** 推理信封：原样持久化，投影原样回传；工具轮可为空文本仅携带信封。 */
      providerState?: ProviderState
    }
  | { type: 'tool/call'; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'tool/result'; callId: string; name: string; ok: boolean; content: string; data?: Record<string, unknown> }
)

/**
 * 循环主动中止一轮：记录系统通知，不冒充 assistant 回复。
 * 目前只有一种来源——工具步用尽后的收尾请求仍返回工具调用（异常路径）；
 * 投影不把它送进模型历史，只用于界面与日志追溯。
 */
type RunPayload = {
  type: 'run/aborted'
  step: number
  reason: 'max-steps'
  text: string
}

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
  /** 所属 agent id；会话身份的一部分。 */
  agentId: string
  /** 所属项目 id；会话身份的一部分，创建时确定，之后不变。 */
  projectId: string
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
  /** 当前活跃会话 id；未进入任何会话时访问会抛错。 */
  readonly activeId: string
  /** 当前活跃会话实例；切换后必然已加载。 */
  readonly active: Session
  /** 安全读取活跃会话 id；未进入任何会话时返回 null（不抛错，供运行时目录解析等场景使用）。 */
  getActiveId(): string | null
  /** 磁盘上所有会话 id（扫描 sessions 目录，合并已创建未落盘的实例）。 */
  list(): Promise<string[]>
  /** 只读摘要：有驻留实例时读内存事件，否则直接读日志。 */
  summarize(id: string): Promise<SessionFacts>
  /** 只读事件：有驻留实例时返回内存视图，否则直接读日志（不创建实例、不持锁）。 */
  readEvents(id: string): Promise<readonly SessionEvent[]>
  /** 创建新会话：生成唯一 id，并绑定所属 agent 与项目。 */
  create(agentId: string, projectId: string): Promise<{ id: string; session: Session }>
  /** 读取会话所属 agent；缺失视为数据损坏并抛错。 */
  getAgentId(id: string): Promise<string>
  /** 读取会话所属项目 id；meta 缺失或损坏视为数据损坏并抛错（与 getAgentId 对称）。 */
  getProjectId(id: string): Promise<string>
  /**
   * 列出属于指定项目的会话 id。
   *
   * meta 不可读的会话无法判定归属，跳过而不抛错——单条坏数据不应阻断批量操作。
   */
  listProjectSessions(projectId: string): Promise<string[]>
  /**
   * 确保会话暂存目录存在，返回其绝对路径（<sessionsRoot>/<id>/scratch）。
   *
   * 暂存目录是模型可写、与用户项目目录隔离的区域：中间产物、临时脚本落这里，
   * 不污染仓库；删除会话时随会话目录一并清理。按需创建，未使用过就没有空目录。
   */
  ensureScratchDir(id: string): Promise<string>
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
  /**
   * 覆盖写保护：当前活跃会话是否已通过 read_file 成功读过该绝对路径。
   * workingDir 用于把事件里记录的相对路径展开成绝对路径再比较（Windows 忽略大小写一并归一）；
   * 没有活跃会话时返回 false。数据源是会话事件日志，归会话域，工具层不持有会话状态。
   */
  hasReadFile(workingDir: string, absolutePath: string): Promise<boolean>
}

/**
 * 检查点策略的接缝。
 * 存储只负责「怎么写」，策略负责「什么时候必须写完」。
 *
 * 调用点由「不变量」决定，而不是由「位置」决定——只在这三处要求事实可靠：
 *   request-context  模型即将依据的历史（崩溃后不能拿残缺历史重放）
 *   tool-outcome     工具结果与产物（花钱或有 effect，不可重放）
 *   turn-finished    本轮收尾（不能让人看到停在半步的对话）
 * 用户输入不在此列：进日志前它是客户端状态，失败时由 UI 保留草稿。
 */
export type CheckpointReason = 'request-context' | 'tool-outcome' | 'turn-finished'

export interface CheckpointService {
  /** 保证该会话此前事件已落盘；无积压时不产生写入与广播。 */
  commit(session: Session, reason: CheckpointReason): Promise<void>
}

export const SESSION_MANAGER_SERVICE_NAME = 'sessionManager'
export const CHECKPOINT_SERVICE_NAME = 'checkpoint'
