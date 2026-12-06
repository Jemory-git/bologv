/**
 * assistant 私有的内置技能源：仅 assistant 可见。
 * 每个技能是一个目录（<name>/SKILL.md），未来可放脚本等附属文件；本文件只收集来源。
 */
import codeReview from './code-review/SKILL.md'
import imageEdit from './image-edit/SKILL.md'
import weeklyReport from './weekly-report/SKILL.md'

/** assistant 私有内置技能源文本；挂在 assistantAgent.skillSources 上，由组合根聚合。 */
export const assistantSkillSources: readonly string[] = [weeklyReport, imageEdit, codeReview]
