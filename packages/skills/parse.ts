/**
 * skill 解析原语：纯函数，不碰文件系统。
 *
 * 内置 skill 来自 bundle 里的 .md 文本，外置 skill 来自用户目录的文件内容，
 * 两条来源共用同一套解析与校验，避免「手写 skill 能启动、UI 保存的 skill 却不行」。
 */

import type { Skill } from './types.ts'

/** skill 名格式：kebab-case，与目录名一致，便于模型原样引用。 */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * 字段上限：skill 目录每轮进 prompt，过长会挤占 context。
 * 写入侧（HTTP / create_skill 工具）共用同一组数字，避免两条入口各自设限。
 */
export const SKILL_LIMITS = {
  name: 64,
  uiName: 40,
  description: 200,
  body: 20_000,
} as const

/** frontmatter 界定：首行 --- 到下一处 --- 之间为元信息，其余为正文。 */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

// —— 解析 ——

/** 解析单个 SKILL.md 文本；格式不合法直接抛错。 */
export function parseSkill(raw: string): Skill {
  const match = FRONTMATTER.exec(raw)
  if (match === null) throw new Error('skill 文件缺少 frontmatter（格式：--- name/uiName/description ---）')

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

/** 批量解析并保证名字唯一；用于内置 skill，让格式错误在启动时暴露。 */
export function parseSkills(sources: readonly string[]): Skill[] {
  const parsed = sources.map(parseSkill)
  const seen = new Set<string>()
  for (const skill of parsed) {
    if (seen.has(skill.name)) throw new Error(`skill 名重复：${skill.name}`)
    seen.add(skill.name)
  }
  return parsed
}

/** 字段校验：解析与 HTTP 写入共用，保证两条入口规则一致。 */
export function assertSkillFields(skill: Skill): void {
  if (!SKILL_NAME_PATTERN.test(skill.name)) {
    throw new Error(`skill name 必须是 kebab-case：${JSON.stringify(skill.name)}`)
  }
  if (skill.uiName === '') throw new Error(`skill ${skill.name} 缺少 uiName`)
  if (skill.description === '') throw new Error(`skill ${skill.name} 缺少 description`)
  if (skill.body === '') throw new Error(`skill ${skill.name} 正文为空`)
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

/** 极简 key: value 解析；skill 只需要 name / uiName / description 三个标量字段。 */
function readFields(head: string): Map<string, string> {
  const fields = new Map<string, string>()
  for (const line of head.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const index = line.indexOf(':')
    if (index <= 0) throw new Error(`skill frontmatter 行格式错误：${line.trim()}`)
    fields.set(line.slice(0, index).trim(), line.slice(index + 1).trim())
  }
  return fields
}
