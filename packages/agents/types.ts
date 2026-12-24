/**
 * agent 定义契约：一个 agent = persona（prompt）+ 编排范式（loopKind）。
 *
 * 所有 agent 都可以作为主对话入口，也都可以被 handoff 接手：身份不再由 role 划分，
 * 「谁在跑」由会话事件日志里的移交链决定，运行期据此取 agent 与循环。
 * agent 只描述「是谁、怎么想」，不关心内核插件如何装配——
 * 运行期目录由 agent-registry 插件构建，静态定义仅登记进 AGENTS。
 */

import type { Callable, LoopKind, PromptPlanContext } from '@pkg/loop'
import type { SkillMeta } from '@pkg/skills'
import type { Tool } from '@pkg/tools'

/** prompt 构建输入：本轮可调用能力（工具 + 动作）两份视图 + 运行期环境（项目、工作目录、请求上限、skill 目录）。 */
export interface SystemPromptInput {
  callable: readonly Callable[]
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
   * plan-and-execute 专属阶段事实：仅 PAE 循环的请求携带，
   * ReAct 请求不带它，buildPrompt 忽略即可。
   * 形状与循环侧共用 PromptPlanContext，杜绝两份声明漂移。
   */
  plan?: PromptPlanContext
}

/** prompt 构建产物：静态段与动态段分开，由循环决定摆放位置。 */
export interface SystemPromptParts {
  static: string
  dynamic: string
}

/** agent 定义：身份 + prompt 体系 + 请求预算 + 编排范式。纯数据 + 一个构建函数，可被静态登记。 */
export interface AgentDefinition {
  /** 稳定标识；会话 meta 记录创建时的 agent，恢复会话时据此找回起点。 */
  id: string
  /** 面向用户的名称。 */
  name: string
  /** 一句话说明适用场景：UI 选择器与 handoff 目标目录共用。 */
  description: string
  /** 单轮最多进行的请求次数；最后一次请求照常下发工具，但该步发起的调用一律不执行，只消费文本输出。 */
  maxSteps: number
  /** 使用的编排范式；运行期由注册表按此取循环。 */
  loopKind: LoopKind
  /** 用本 agent 的 prompt 体系构建 static / dynamic。 */
  buildPrompt(input: SystemPromptInput): SystemPromptParts
  /**
   * 本 agent 私有的内置 skill 源（.md 文本），仅该 agent 可见。
   * 公共 skill 走 shared 目录，不挂在这里；解析与合并归 skills 包，agent 只声明来源。
   */
  skillSources?: readonly string[]
}

/** 运行期视图：定义 + 已绑定 skills 的 prompt 构建器。项目与工作目录由调用方按本轮上下文传入。 */
export interface AgentRuntime {
  definition: AgentDefinition
  /** 构建器；调用方提供 callable / catalog / 请求上限与本轮上下文（项目、工作目录），skills 由注册表绑定。 */
  buildSystemPrompt: (input: {
    callable: readonly Callable[]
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
  /** 全部 agent 定义（入口选择器与 handoff 目标目录共用）。 */
  list(): AgentDefinition[]
  /** 按 id 取运行期视图；不存在返回 undefined。 */
  get(id: string): AgentRuntime | undefined
  /** 默认 agent；新建会话未指定时使用。 */
  default(): AgentRuntime
}

/** agent 注册表服务名；由 agent-registry 插件提供。 */
export const AGENT_REGISTRY_SERVICE_NAME = 'agentRegistry'