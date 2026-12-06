/**
 * coder 私有的内置技能源：仅 coder 可见。
 * 每个技能是一个目录（<name>/SKILL.md），未来可放附属文件；本文件只收集来源。
 */
import refactor from './refactor/SKILL.md'

/** coder 私有内置技能源文本；挂在 coderAgent.skillSources 上，由组合根聚合。 */
export const coderSkillSources: readonly string[] = [refactor]
