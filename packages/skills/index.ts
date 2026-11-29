/**
 * 技能解析与目录装配：纯函数，不碰文件系统。
 *
 * 内置技能来自 bundle 里的 .md 文本，外置技能来自用户目录的文件内容，
 * 两条来源共用同一套解析与校验，避免「手写技能能启动、UI 保存的技能却不行」。
 */

import type { Skill, SkillCatalogService, SkillScope, SkillSummary } from './types.ts'

export * from './types.ts'

/** 技能名格式：kebab-case，与目录名一致，便于模型原样引用。 */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** frontmatter 界定：首行 --- 到下一处 --- 之间为元信息，其余为正文。 */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

// —— 解析 ——

/** 解析单个 SKILL.md 文本；格式不合法直接抛错。 */
export function parseSkill(raw: string): Skill {
  const match = FRONTMATTER.exec(raw)
  if (match === null) throw new Error('技能文件缺少 frontmatter（格式：--- name/uiName/description ---）')

  const fields = readFields(match[1] ?? '')
  const skill: Skill = {
    name: fields.get('name') ?? '',
    uiName: fields.get('uiName') ?? '',
    description: fields.get('description') ?? '',
    body: (match[2] ?? '').trim(),
  }
  assertSkillFields(skill)
  return skill
}

/** 批量解析并保证名字唯一；用于内置技能，让格式错误在启动时暴露。 */
export function parseSkills(sources: readonly string[]): Skill[] {
  const parsed = sources.map(parseSkill)
  const seen = new Set<string>()
  for (const skill of parsed) {
    if (seen.has(skill.name)) throw new Error(`技能名重复：${skill.name}`)
    seen.add(skill.name)
  }
  return parsed
}

/** 字段校验：解析与 HTTP 写入共用，保证两条入口规则一致。 */
export function assertSkillFields(skill: Skill): void {
  if (!SKILL_NAME_PATTERN.test(skill.name)) {
    throw new Error(`技能 name 必须是 kebab-case：${JSON.stringify(skill.name)}`)
  }
  if (skill.uiName === '') throw new Error(`技能 ${skill.name} 缺少 uiName`)
  if (skill.description === '') throw new Error(`技能 ${skill.name} 缺少 description`)
  if (skill.body === '') throw new Error(`技能 ${skill.name} 正文为空`)
}

/** 序列化为 SKILL.md：frontmatter 由程序生成，字段值不允许换行。 */
export function formatSkill(skill: Skill): string {
  const head = [
    '---',
    `name: ${skill.name}`,
    `uiName: ${skill.uiName}`,
    `description: ${skill.description}`,
    '---',
    '',
  ].join('\n')
  return `${head}\n${skill.body.trim()}\n`
}

/** 极简 key: value 解析；技能只需要 name / uiName / description 三个标量字段。 */
function readFields(head: string): Map<string, string> {
  const fields = new Map<string, string>()
  for (const line of head.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const index = line.indexOf(':')
    if (index <= 0) throw new Error(`技能 frontmatter 行格式错误：${line.trim()}`)
    fields.set(line.slice(0, index).trim(), line.slice(index + 1).trim())
  }
  return fields
}

// —— 目录 ——

/**
 * 装配运行时目录：内置优先，外置同名条目被忽略并留痕。
 *
 * 同名覆盖会让「为什么模型行为变了」无从排查，因此冲突在加载层就拒绝，
 * 创建入口（HTTP）也会提前拦截；这里只兜底手工放进用户目录的冲突目录。
 */
export function createSkillsManager(options: {
  builtin: readonly Skill[]
  loadUser: () => Promise<readonly Skill[]>
}): SkillCatalogService {
  const entries = new Map<string, { skill: Skill; scope: SkillScope }>()

  function rebuild(userSkills: readonly Skill[]): void {
    entries.clear()
    for (const skill of options.builtin) entries.set(skill.name, { skill, scope: 'builtin' })
    for (const skill of userSkills) {
      if (entries.has(skill.name)) {
        console.warn(`[skills] 已存在同名skill ${skill.name}`)
        continue
      }
      entries.set(skill.name, { skill, scope: 'user' })
    }
  }

  return {
    list: (): SkillSummary[] =>
      [...entries.values()].map(({ skill, scope }) => ({
        name: skill.name,
        uiName: skill.uiName,
        description: skill.description,
        scope,
      })),
    get: (name) => entries.get(name)?.skill,
    scopeOf: (name) => entries.get(name)?.scope,
    async reload() {
      rebuild(await options.loadUser())
    },
  }
}
