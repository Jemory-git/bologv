/**
 * coder 私有的内置 skill 源：仅 coder 可见。
 * 每个 skill 是一个目录（<name>/SKILL.md），未来可放附属文件；本文件只收集来源。
 */
import refactor from './refactor/SKILL.md'

/** coder 私有内置 skill 源文本；挂在 coderAgent.skillSources 上，由组合根聚合。 */
export const coderSkillSources: readonly string[] = [refactor]
