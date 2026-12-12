/**
 * assistant 私有的内置 skill 源：仅 assistant 可见。
 * 每个 skill 是一个目录（<name>/SKILL.md），未来可放脚本等附属文件；本文件只收集来源。
 */
import codeReview from './code-review/SKILL.md'
import imageEdit from './image-edit/SKILL.md'
import webSectionDigest from './web-section-digest/SKILL.md'
import weeklyReport from './weekly-report/SKILL.md'

/** assistant 私有内置 skill 源文本；挂在 assistantAgent.skillSources 上，由组合根聚合。 */
export const assistantSkillSources: readonly string[] = [weeklyReport, imageEdit, codeReview, webSectionDigest]
