/**
 * agent 定义契约：一个 agent = persona（prompt）+ 角色（conversation / executor）。
 *
 * conversation 是与用户对话的入口，编排固定为 ReAct 基座；
 * executor 不直接面向用户，由 conversation agent 经 dispatch_agent 按需委托，自带编排循环。
 * agent 只描述「是谁、怎么想」，不关心内核插件如何装配——
 * 运行期目录由 agent-registry 插件构建，静态定义仅登记进 AGENTS。
 */

import type { LoopKind, PromptPlanContext } from '@pkg/loop'
import type { SkillMeta } from '@pkg/skills'
import type { Tool } from '@pkg/tools'

/** prompt 构建输入：工具两份视图 + 运行期环境（项目、工作目录、请求上限、skill 目录）。 */
export interface SystemPromptInput {
  callable: readonly Tool[]
  catalog: readonly Tool[]
  /** 单轮请求次数上限；用同一份事实告诉模型预算，避免它把步数花在探测上。 */
  maxSteps: number
  /** 本轮还剩几次请求（含本次）。模型据此在预算将尽时先落盘收尾，而不是继续扩张。 */
  remainingSteps: number
  /** 当前会话所属项目的显示名；工作目录由该项目决定。 */
  projectName: string
  /** 是否归属默认项目：默认项目只是托管锚点，UI 与 prompt 都不称其为「项目」。 */
  isDefaultProject: boolean
  workingDir: string
  skills?: readonly SkillMeta[]
  /**
   * plan-and-execute 专属阶段事实：仅 PAE 循环的请求携带（executor 子会话），
   * conversation agent 的 ReAct 请求不带它，buildPrompt 忽略即可。
   * 形状与循环侧共用 PromptPlanContext，杜绝两份声明漂移。
   */
  plan?: PromptPlanContext
}

/** prompt 构建产物：静态段与动态段分开，由循环决定摆放位置。 */
export interface SystemPromptParts {
  static: string
  dynamic: string
}

/** agent 定义的公共部分：身份 + prompt 体系 + 请求预算。纯数据 + 一个构建函数，可被静态登记。 */
interface AgentBase {
  /** 稳定标识；会话 meta 记录它，恢复会话时据此找回 agent。 */
  id: string
  /** 面向用户的名称。 */
  name: string
  /** 一句话说明适用场景：conversation 供 UI 选择器展示，executor 供 dispatch 目录渲染。 */
  description: string
  /** 单轮最多进行的请求次数；最后一次请求不提供工具，只用来输出答复。 */
  maxSteps: number
  /** 用本 agent 的 prompt 体系构建 static / dynamic。 */
  buildPrompt(input: SystemPromptInput): SystemPromptParts
  /**
   * 本 agent 私有的内置 skill 源（.md 文本），仅该 agent 可见。
   * 公共 skill 走 shared 目录，不挂在这里；解析与合并归 skills 包，agent 只声明来源。
   */
  skillSources?: readonly string[]
}

/** 对话 agent：与用户接触的入口；编排固定为 ReAct 基座，不声明循环。 */
export interface ConversationAgentDefinition extends AgentBase {
  role: 'conversation'
}

/** 执行器 agent：由对话 agent 经 dispatch_agent 委托运行；编排循环由自己声明。 */
export interface ExecutorAgentDefinition extends AgentBase {
  role: 'executor'
  /** 使用的编排范式。 */
  loopKind: LoopKind
}

export type AgentDefinition = ConversationAgentDefinition | ExecutorAgentDefinition

/** 运行期视图：定义 + 已绑定 skills 的 prompt 构建器。项目与工作目录由调用方按本轮上下文传入。 */
export interface AgentRuntime {
  definition: AgentDefinition
  /** 构建器；调用方提供 callable / catalog / 请求上限与本轮上下文（项目、工作目录），skills 由注册表绑定。 */
  buildSystemPrompt: (input: {
    callable: readonly Tool[]
    catalog: readonly Tool[]
    maxSteps: number
    /** 本轮剩余请求数（含本次）；循环逐请求计算，其它调用方按剩余预算原样透传。 */
    remainingSteps: number
    projectName: string
    isDefaultProject: boolean
    workingDir: string
    /** plan-and-execute 透传；非 PAE agent 忽略。形状与循环侧共用 PromptPlanContext。 */
    plan?: PromptPlanContext
  }) => SystemPromptParts
}

/** agent 目录：agent-registry 插件构造并作为服务提供，路由与循环消费。 */
export interface AgentRegistry {
  /** 对话 agent 定义（UI 选择器用）；executor 不进选择器。 */
  list(): ConversationAgentDefinition[]
  /** 执行器 agent 定义（dispatch_agent 目录用）。 */
  executors(): ExecutorAgentDefinition[]
  /** 按 id 取运行期视图（含 executor）；不存在返回 undefined。 */
  get(id: string): AgentRuntime | undefined
  /** 默认对话 agent；新建会话未指定时使用。 */
  default(): AgentRuntime
}

/** agent 注册表服务名；由 agent-registry 插件提供。 */
export const AGENT_REGISTRY_SERVICE_NAME = 'agentRegistry'
