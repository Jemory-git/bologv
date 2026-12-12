/**
 * agent 注册表插件：把静态定义与运行期环境（skill 目录）
 * 绑成运行期视图，作为服务提供给路由与循环消费。
 *
 * skill 目录从 ctx 取（SKILL_CATALOG_SERVICE_NAME）——外置 skill 写入后由 HTTP 触发
 * reload，下一次构建 prompt 时调用 skills.forAgent(agentId) 即拿到「公共 + 本 agent 私有」
 * 的最新目录，与工具热更新同语义。
 * workingDir 不在此绑定：它随活跃会话的项目变化，由调用方（chat 路由）按当前会话
 * 解析后通过 buildSystemPrompt 的 input 传入，确保 prompt 显示的工作目录与工具沙箱根一致。
 */

import type { PluginObject } from '@pkg/cordis'
import { SKILL_CATALOG_SERVICE_NAME, type SkillCatalogService } from '@pkg/skills'
import { AGENTS } from './definitions.ts'
import {
  AGENT_REGISTRY_SERVICE_NAME,
  type AgentRegistry,
  type AgentRuntime,
  type ConversationAgentDefinition,
  type ExecutorAgentDefinition,
} from './types.ts'

// 预留：未来可注入与会话无关的全局 prompt 环境；当前 workingDir 由调用方按会话传入。
export type AgentRegistryConfig = Record<never, never>

export const agentRegistryPlugin: PluginObject = {
  name: 'agent-registry',
  inject: [SKILL_CATALOG_SERVICE_NAME],
  apply(ctx) {
    const skills = ctx.require<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME)

    const runtimes = new Map<string, AgentRuntime>()
    for (const definition of AGENTS) {
      // 预算是循环的硬边界（最后一次请求无工具），非法值会让「最后一次」这一前提失效，
      // 与其在运行期抛错，不如启动即失败。
      if (!Number.isInteger(definition.maxSteps) || definition.maxSteps < 1) {
        throw new Error(`agent「${definition.id}」的 maxSteps 必须是 >= 1 的整数`)
      }
      runtimes.set(definition.id, {
        definition,
        // workingDir 从 promptInput 取（调用方按当前会话解析）；skills 每次现取，reload 后下一轮即见。
        buildSystemPrompt: (promptInput) =>
          definition.buildPrompt({
            ...promptInput,
            skills: skills.forAgent(definition.id).list(),
          }),
      })
    }

    // 选择器只列对话 agent；默认取首个对话 agent。executor 只能被 dispatch，不能开对话。
    const conversations = AGENTS.filter((d): d is ConversationAgentDefinition => d.role === 'conversation')
    const first = conversations[0]
    if (first === undefined) throw new Error('agent 注册表：至少需要一个 conversation agent')
    const defaultRuntime = runtimes.get(first.id)
    if (defaultRuntime === undefined) throw new Error(`默认 agent「${first.id}」未登记`)

    ctx.provide<AgentRegistry>(AGENT_REGISTRY_SERVICE_NAME, {
      list: () => conversations,
      executors: () => AGENTS.filter((d): d is ExecutorAgentDefinition => d.role === 'executor'),
      get: (id) => runtimes.get(id),
      default: () => defaultRuntime,
    })
  },
}
