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
import type { Tool } from '@pkg/tools'

// —— 输入与注入 ——

/** 一次用户输入：文本可以为空，但文本与引用不能同时为空。 */
export interface AgentInput {
  text: string
  references?: readonly ReferenceMeta[]
}

/** 引用路径 → 图片多模态片段（capable 模型直传）；读取失败的图片不内嵌。 */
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
