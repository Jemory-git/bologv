/**
 * skill 目录插件：把公共内置、各 agent 私有内置与外置 skill（用户目录）合并成运行时目录，
 * 作为服务提供给 prompt 构建 / load_skill / HTTP / create_skill 四处消费。
 *
 * 源文本与三个外置读写器由组合根经 config 注入——skills 包保持纯函数、不碰文件系统，
 * 也不反向依赖 agent 域（skill 源归 agent 包，若 skills 包 import 它会成环）。
 * apply 先 await reload() 再 provide，保证 inject 本服务的插件拿到的是已加载完的目录。
 */

import type { PluginObject } from '@pkg/cordis'
import { SKILL_CATALOG_SERVICE_NAME, type OwnedSkill, type Skill, type SkillCatalogService, type SkillOwner } from './types.ts'
import { createSkillsManager } from './manager.ts'

export interface SkillsPluginConfig {
  /** 公共内置 skill 源（.md 文本）；所有 agent 可见；缺失时 apply 内抛错。 */
  sharedSources?: readonly string[]
  /** 各 agent 私有内置 skill 源，按 agentId 分组；仅所属 agent 可见；缺失时 apply 内抛错。 */
  agentSources?: Record<string, readonly string[]>
  /** 读取外置 skill（用户目录），每项自带归属（shared/ 或某 agentId）；缺失时 apply 内抛错。 */
  loadUser?: () => Promise<readonly OwnedSkill[]>
  /** 写入外置 skill（返回落盘目录）；缺失时 apply 内抛错。 */
  saveUser?: (skill: Skill, owner: SkillOwner) => Promise<string>
  /** 删除外置 skill 目录；缺失时 apply 内抛错。 */
  removeUser?: (name: string, owner: SkillOwner) => Promise<void>
}

export const skillsPlugin: PluginObject = {
  name: 'skills',
  async apply(ctx, rawConfig) {
    const { sharedSources, agentSources, loadUser, saveUser, removeUser } = (rawConfig ?? {}) as SkillsPluginConfig
    if (sharedSources === undefined || agentSources === undefined || loadUser === undefined || saveUser === undefined || removeUser === undefined) {
      throw new Error('skills: 缺少必需的配置项 sharedSources / agentSources / loadUser / saveUser / removeUser')
    }
    const manager = createSkillsManager({ sharedSources, agentSources, loadUser, saveUser, removeUser })
    // 首次加载：公共内置 + 各 agent 私有内置 + 外置合并完再对外提供，避免消费方拿到空目录。
    await manager.reload()
    ctx.provide<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME, manager)
  },
}
