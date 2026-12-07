/**
 * 运行时目录装配：公共内置 + 各 agent 私有内置 + 公共外置，合并为全局唯一目录。
 *
 * 纯函数、不碰文件系统：源文本与外置读取器均由调用方（组合根）注入。
 * 名字全局唯一：跨池重名（公共 vs 某 agent 私有）在合并时忽略后者并留痕，
 * 保证 load_skill 按名全局加载时不会歧义。
 */

import { parseSkills } from './parse.ts'
import type { Skill, SkillCatalogService, SkillOwner, SkillScope, SkillSummary } from './types.ts'

interface Entry {
  skill: Skill
  scope: SkillScope
  owner: SkillOwner
}

export function createSkillsManager(options: {
  /** 公共内置 skill 源（.md 文本）；所有 agent 可见。 */
  sharedSources: readonly string[]
  /** 各 agent 私有内置 skill 源，按 agentId 分组；仅所属 agent 可见。 */
  agentSources: Record<string, readonly string[]>
  /** 读取公共外置 skill（用户目录）；当前阶段用户自定义全部归公共。 */
  loadUser: () => Promise<readonly Skill[]>
}): SkillCatalogService {
  // 内置源静态不变：解析一次缓存，reload 只重读外置，避免重复解析。
  const sharedBuiltin = parseSkills(options.sharedSources)
  const agentBuiltin = new Map<string, Skill[]>()
  for (const [agentId, sources] of Object.entries(options.agentSources)) {
    agentBuiltin.set(agentId, parseSkills(sources))
  }

  const entries = new Map<string, Entry>()

  /** 登记一条；同名已存在则忽略后注册者并留痕（跨池重名兜底）。 */
  function register(skill: Skill, scope: SkillScope, owner: SkillOwner): void {
    if (entries.has(skill.name)) {
      console.warn(`[skills] 已存在同名 skill ${skill.name}，后注册的被忽略`)
      return
    }
    entries.set(skill.name, { skill, scope, owner })
  }

  function rebuild(userSkills: readonly Skill[]): void {
    entries.clear()
    // 公共内置优先，其次各 agent 私有内置，最后公共外置。
    for (const skill of sharedBuiltin) register(skill, 'builtin', 'shared')
    for (const [agentId, skills] of agentBuiltin) {
      for (const skill of skills) register(skill, 'builtin', agentId)
    }
    for (const skill of userSkills) register(skill, 'user', 'shared')
  }

  const toSummary = ({ skill, scope, owner }: Entry): SkillSummary => ({
    name: skill.name,
    uiName: skill.uiName,
    description: skill.description,
    scope,
    owner,
  })

  return {
    list: () => [...entries.values()].map(toSummary),
    listFor: (agentId) =>
      [...entries.values()]
        .filter((entry) => entry.owner === 'shared' || entry.owner === agentId)
        .map(toSummary),
    get: (name) => entries.get(name)?.skill,
    ownerOf: (name) => entries.get(name)?.owner,
    scopeOf: (name) => entries.get(name)?.scope,
    async reload() {
      rebuild(await options.loadUser())
    },
  }
}
