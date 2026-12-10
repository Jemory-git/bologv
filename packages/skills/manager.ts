/**
 * 运行时目录装配：公共内置 + 各 agent 私有内置 + 外置，合并为全局唯一目录。
 *
 * 纯函数、不碰文件系统：源文本与三个外置读写器均由调用方（组合根）注入。
 * 外置 skill 自带归属（共享区或某 agent 私有区），内置 skill 的归属来自来源声明。
 * 名字全局唯一：跨池重名在合并时忽略后者并留痕——load_skill 按名全局解析，
 * 同名多归属会让它解析错，因此写入侧也必须先做重名校验。
 */

import { SkillExistsError, SkillNotFoundError, SkillReadonlyError } from './errors.ts'
import { parseSkills } from './parse.ts'
import type { OwnedSkill, Skill, SkillCatalogService, SkillOwner, SkillScope, SkillSummary } from './types.ts'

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
  /** 读取外置 skill（用户目录），每项自带归属。 */
  loadUser: () => Promise<readonly OwnedSkill[]>
  /** 写入一个外置 skill；返回落盘目录。 */
  saveUser: (skill: Skill, owner: SkillOwner) => Promise<string>
  /** 删除一个外置 skill 目录。 */
  removeUser: (name: string, owner: SkillOwner) => Promise<void>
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

  function rebuild(userSkills: readonly OwnedSkill[]): void {
    entries.clear()
    // 公共内置优先，其次各 agent 私有内置，最后外置（共享与 agent 私有各自带归属）。
    for (const skill of sharedBuiltin) register(skill, 'builtin', 'shared')
    for (const [agentId, skills] of agentBuiltin) {
      for (const skill of skills) register(skill, 'builtin', agentId)
    }
    for (const { skill, owner } of userSkills) register(skill, 'user', owner)
  }

  /** 重读外置并合并；写操作也走它，保证「落盘 → 可见」只有一条路径。 */
  async function reload(): Promise<void> {
    rebuild(await options.loadUser())
  }

  /** 可写外置 skill 的归属：不存在与内置分别给出明确错误，调用方不必各查一遍。 */
  function editableOwnerOf(name: string): SkillOwner {
    const entry = entries.get(name)
    if (entry === undefined) throw new SkillNotFoundError(name)
    if (entry.scope === 'builtin') throw new SkillReadonlyError(name)
    return entry.owner
  }

  const toSummary = ({ skill, scope, owner }: Entry): SkillSummary => ({
    name: skill.name,
    uiName: skill.uiName,
    description: skill.description,
    scope,
    owner,
  })

  /** 可见性只有一条规则：公共 skill 所有人可见，私有 skill 仅归属 agent 可见。 */
  const visibleTo = (entry: Entry, agentId: string): boolean =>
    entry.owner === 'shared' || entry.owner === agentId

  const visibleEntries = (agentId: string): Entry[] =>
    [...entries.values()].filter((entry) => visibleTo(entry, agentId))

  return {
    list: () => [...entries.values()].map(toSummary),
    forAgent: (agentId) => ({
      list: () => visibleEntries(agentId).map(toSummary),
      get: (name) => {
        const entry = entries.get(name)
        return entry !== undefined && visibleTo(entry, agentId) ? entry.skill : undefined
      },
    }),
    get: (name) => entries.get(name)?.skill,
    exists: (name) => entries.has(name),
    ownerOf: (name) => entries.get(name)?.owner,
    scopeOf: (name) => entries.get(name)?.scope,

    async create(skill, owner) {
      if (entries.has(skill.name)) throw new SkillExistsError(skill.name)
      const dir = await options.saveUser(skill, owner)
      await reload()
      return dir
    },

    async update(skill) {
      const owner = editableOwnerOf(skill.name)
      const dir = await options.saveUser(skill, owner)
      await reload()
      return dir
    },

    async remove(name) {
      const owner = editableOwnerOf(name)
      await options.removeUser(name, owner)
      await reload()
    },

    reload,
  }
}
