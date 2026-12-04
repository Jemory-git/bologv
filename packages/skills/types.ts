/**
 * 技能契约：内置（bundle）与外置（用户目录）技能共用一份。
 *
 * 这里只描述「技能是什么」，不含任何 IO：来源由组合根决定，
 * 消费方（prompt、load_skill、HTTP）只看合并后的目录，不关心技能存在哪。
 */

/** 技能来源：随应用分发（只读）或用户目录（可编辑）。 */
export type SkillScope = 'builtin' | 'user'

export interface SkillMeta {
  /** 全局唯一标识；模型通过它 load_skill，正文标题也用它。 */
  name: string
  /** 面向用户的短名称（如「周报生成」）；UI 展示用，模型看到的仍是 name + description。 */
  uiName: string
  /** 一句话说明适用场景，写给模型看，同时作为 UI 卡片的副文案。 */
  description: string
}

/** 完整技能：body 是 SKILL.md 的方法说明，由 load_skill 原样返回给模型。 */
export interface Skill extends SkillMeta {
  body: string
}

/** 列表项：元信息 + 来源，供 UI 区分只读与可编辑。 */
export interface SkillSummary extends SkillMeta {
  scope: SkillScope
}

/** 技能目录（消费方视角）：prompt 与 load_skill 只需要这两件事。 */
export interface SkillCatalog {
  list(): SkillMeta[]
  get(name: string): Skill | undefined
}

/**
 * 运行时目录服务：在 SkillCatalog 之上多了来源查询与热更新。
 *
 * 外置技能写入磁盘后调用 reload()，下一次请求构建 prompt 时即可见；
 * 本轮已构建的 context 不会回溯修改，与工具热更新同一语义。
 */
export interface SkillCatalogService extends SkillCatalog {
  list(): SkillSummary[]
  /** 技能来源；不存在返回 undefined。 */
  scopeOf(name: string): SkillScope | undefined
  /** 重新读取外置技能并与内置合并。 */
  reload(): Promise<void>
}

export const SKILLS_CATALOG_SERVICE_NAME = 'skillsCatalog'
