/**
 * 技能注册表：随 agent 发布的静态资产，与 prompts 同级、同生命周期。
 *
 * 每个技能是 skills/<name>/SKILL.md：首部 frontmatter 声明 name、uiName 与 description。
 * uiName 只供 UI 展示，不进模型上下文；正文是给模型看的操作流程。
 * 新增技能 = 新建目录 + 这里 import 加一行。
 *
 * 与 prompt 段的区别：prompt 段每次请求插值渲染，技能正文原样交给模型，
 * 不做 {{marker}} 替换——避免正文里的普通大括号被当成占位符抛错。
 */

import type { PluginObject } from '@pkg/cordis'
import {
  SKILLS_CATALOG_SERVICE_NAME,
  type Skill,
  type SkillCatalog,
  type SkillMeta,
} from '@pkg/tools/types.ts'
import codeReview from './code-review/SKILL.md'
import imageEdit from './image-edit/SKILL.md'
import weeklyReport from './weekly-report/SKILL.md'

// —— 技能源 ——

/** 技能文件原文（含 frontmatter）；.md 由 esbuild text loader 烘焙进 bundle。 */
const sources: readonly string[] = [weeklyReport, imageEdit, codeReview]

// —— 解析规则 ——

/** frontmatter 界定：首行 --- 到下一处 --- 之间为元信息，其余为正文。 */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

/** 技能名格式：kebab-case，与目录名一致，便于模型原样引用。 */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// —— 注册表 ——

// 解析在模块初始化时完成：规则常量必须先于此处求值（函数声明会提升，const 不会）。
const skills: readonly Skill[] = parseSkills(sources)

/** 供组合根注入：一份给 load_skill 读正文，一份给 system prompt 渲染目录。 */
export const assistantSkills: SkillCatalog = {
  list: () => skills.map(({ name, uiName, description }): SkillMeta => ({ name, uiName, description })),
  get: (name) => skills.find((skill) => skill.name === name),
}

// —— Cordis 服务 ——

/**
 * 把静态技能目录挂成服务，供 HTTP 层列出技能。
 *
 * 与 toolManager 拿到的 assistantSkills 是同一份数据：
 * 工具读正文、prompt 读目录、UI 读元信息，三者看到的技能集合不会漂移。
 */
export const skillsPlugin: PluginObject = {
  name: 'skills-catalog',
  apply(ctx) {
    ctx.provide<SkillCatalog>(SKILLS_CATALOG_SERVICE_NAME, assistantSkills)
  },
}

// —— 解析 ——

/** 逐个解析并校验：元信息完整、name 合法且全局唯一。 */
function parseSkills(list: readonly string[]): Skill[] {
  const parsed = list.map(parseSkill)
  const seen = new Set<string>()
  for (const skill of parsed) {
    if (seen.has(skill.name)) throw new Error(`技能名重复：${skill.name}`)
    seen.add(skill.name)
  }
  return parsed
}

function parseSkill(raw: string): Skill {
  const match = FRONTMATTER.exec(raw)
  if (match === null) throw new Error('技能文件缺少 frontmatter（格式：--- name/description ---）')

  const fields = readFields(match[1] ?? '')
  const name = fields.get('name') ?? ''
  const uiName = fields.get('uiName') ?? ''
  const description = fields.get('description') ?? ''
  const body = (match[2] ?? '').trim()

  if (!SKILL_NAME.test(name)) throw new Error(`技能 name 必须是 kebab-case：${JSON.stringify(name)}`)
  if (uiName === '') throw new Error(`技能 ${name} 缺少 uiName`)
  if (description === '') throw new Error(`技能 ${name} 缺少 description`)
  if (body === '') throw new Error(`技能 ${name} 正文为空`)
  return { name, uiName, description, body }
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
