/**
 * agent 注册表插件：把静态定义与运行期环境（workingDir / 技能目录）
 * 绑成运行期视图，作为服务提供给路由与循环消费。
 *
 * 技能目录从 ctx 取（SKILL_CATALOG_SERVICE_NAME）——外置技能写入后由 HTTP 触发
 * reload，下一次构建 prompt 时调用 skills.listFor(agentId) 即拿到「公共 + 本 agent 私有」
 * 的最新目录，与工具热更新同语义。
 * workingDir 是 boot 时确定的沙箱根，经 config 注入（它不是服务，没有第二消费方）。
 */

import type { PluginObject } from '@pkg/cordis'
import { SKILL_CATALOG_SERVICE_NAME, type SkillCatalogService } from '@pkg/skills'
import { AGENTS } from './definitions.ts'
import { AGENT_REGISTRY_SERVICE_NAME, type AgentRegistry, type AgentRuntime } from './types.ts'

export interface AgentRegistryConfig {
  /** 文件类工具的沙箱根，同时作为模型可见的「工作目录」；缺失时 apply 内抛错。 */
  workingDir?: string
}

export const agentRegistryPlugin: PluginObject = {
  name: 'agent-registry',
  inject: [SKILL_CATALOG_SERVICE_NAME],
  apply(ctx, rawConfig) {
    const { workingDir } = (rawConfig ?? {}) as AgentRegistryConfig
    if (typeof workingDir !== 'string' || workingDir === '') {
      throw new Error('agent-registry: 缺少必需的配置项 workingDir')
    }
    const skills = ctx.require<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME)

    const runtimes = new Map<string, AgentRuntime>()
    for (const definition of AGENTS) {
      runtimes.set(definition.id, {
        definition,
        // 每次构建现取 skills.listFor(id)：公共 + 本 agent 私有，外置 reload 后下一轮即可见。
        buildSystemPrompt: (promptInput) =>
          definition.buildPrompt({
            ...promptInput,
            workingDir,
            skills: skills.listFor(definition.id),
          }),
      })
    }

    const first = AGENTS[0]
    if (first === undefined) throw new Error('agent 注册表为空：至少需要一个 agent 定义')
    const defaultRuntime = runtimes.get(first.id)
    if (defaultRuntime === undefined) throw new Error(`默认 agent「${first.id}」未登记`)

    ctx.provide<AgentRegistry>(AGENT_REGISTRY_SERVICE_NAME, {
      list: () => [...runtimes.values()].map((runtime) => runtime.definition),
      get: (id) => runtimes.get(id),
      default: () => defaultRuntime,
    })
  },
}
