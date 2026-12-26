/**
 * 公共内置 skill 源：随应用分发、所有 agent 可见。
 *
 * 每个 skill 是一个目录（<name>/SKILL.md），未来可在同目录下放脚本等附属文件；
 * 当前阶段只烘焙 SKILL.md 文本，解析与合并归 skills 包，本文件只收集来源。
 */
import troubleshoot from './troubleshoot/SKILL.md'
import explain from './explain/SKILL.md'
import webSectionDigest from './web-section-digest/SKILL.md'

/** 公共内置 skill 源文本；组合根聚合后注入 skills 服务。 */
export const sharedSkillSources: readonly string[] = [troubleshoot, explain, webSectionDigest]
