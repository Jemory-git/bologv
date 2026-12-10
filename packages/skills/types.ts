/**
 * skill 契约：内置（bundle）与外置（用户目录）skill 共用一份。
 *
 * 这里只描述「skill 是什么」，不含任何 IO：来源由组合根决定，
 * 消费方（prompt、load_skill、HTTP）只看合并后的目录，不关心 skill 存在哪。
 */

/** skill 来源：随应用分发（只读）或用户目录（可编辑）。 */
export type SkillScope = 'builtin' | 'user'

export interface SkillMeta {
  /** 全局唯一标识；模型通过它 load_skill，正文标题也用它。 */
  name: string
  /** 面向用户的短名称（如「周报生成」）；UI 展示用，模型看到的仍是 name + description。 */
  uiName: string
  /** 一句话说明适用场景，写给模型看，同时作为 UI 卡片的副文案。 */
  description: string
}

/** 完整 skill：body 是 SKILL.md 的方法说明，由 load_skill 原样返回给模型。 */
export interface Skill extends SkillMeta {
  body: string
}

/** skill 归属：公共（所有 agent 可见）或指定 agent 私有。 */
export type SkillOwner = 'shared' | string

/** 带归属的 skill：外置 skill 的来源在存储层就要带上归属，合并时才知道注册到谁的目录。 */
export interface OwnedSkill {
  skill: Skill
  owner: SkillOwner
}

/** 列表项：元信息 + 来源 + 归属，供 UI 区分只读/可编辑与可见范围。 */
export interface SkillSummary extends SkillMeta {
  scope: SkillScope
  /** 'shared' 为公共 skill；否则为所属 agentId，仅该 agent 可见。 */
  owner: SkillOwner
}

/** skill 目录（消费方视角）：prompt 与 load_skill 只需要这两件事。 */
export interface SkillCatalog {
  list(): SkillMeta[]
  get(name: string): Skill | undefined
}

/**
 * 运行时目录服务：在 SkillCatalog 之上多了来源/归属查询、按 agent 视图、写入与热更新。
 *
 * 写入是目录的一部分而不是 HTTP 或工具各自的附加逻辑：重名校验、落盘、reload 必须原子地
 * 发生在同一处，否则两条写入口会各自实现一遍「写后刷新」的语义。
 * 三个写方法都自带校验与 reload，失败时抛 errors.ts 里的专用错误。
 */
export interface SkillCatalogService extends SkillCatalog {
  /** 全部 skill（公共 + 所有 agent 私有），带 owner —— 管理/HTTP 视角。 */
  list(): SkillSummary[]
  /** 指定 agent 可见的 skill：公共 ∪ 该 agent 私有 —— prompt 构建与工具执行共用这一条可见性规则。 */
  forAgent(agentId: string): SkillCatalog
  /** skill 来源；不存在返回 undefined。 */
  scopeOf(name: string): SkillScope | undefined
  /** 名称是否已被占用（skill 名全局唯一，写入侧的前置校验）。 */
  exists(name: string): boolean
  /** skill 归属；不存在返回 undefined。 */
  ownerOf(name: string): SkillOwner | undefined
  /** 新建外置 skill（已存在则抛 SkillExistsError）；返回落盘目录，写完自动 reload。 */
  create(skill: Skill, owner: SkillOwner): Promise<string>
  /** 覆盖已有的外置 skill（不存在 / 内置分别抛 SkillNotFoundError / SkillReadonlyError）；写完自动 reload。 */
  update(skill: Skill): Promise<string>
  /** 删除外置 skill（不存在 / 内置分别抛错）；删完自动 reload。 */
  remove(name: string): Promise<void>
  /** 重新读取外置 skill 并与内置合并。 */
  reload(): Promise<void>
}

export const SKILL_CATALOG_SERVICE_NAME = 'skillCatalog'
