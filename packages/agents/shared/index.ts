/** 共享 .md prompts：所有 agent 共用的宪法、规则、工具约束、环境信息、目录模板。 */
export { default as constitution } from './prompts/constitution.md'
export { default as rules } from './prompts/rules.md'
export { default as toolPolicy } from './prompts/tool-policy.md'
export { default as environment } from './prompts/environment.md'
export { default as toolCatalog } from './prompts/tool-catalog.md'
export { default as skillCatalog } from './prompts/skill-catalog.md'

/** prompt 构建共享工具：插值、目录渲染。 */
export * from './prompts-utils.ts'

/** prompt 段装配：所有 agent 共用的段序与 marker 取值。 */
export * from './prompt-assembly.ts'

/** 公共内置 skill：所有 agent 共享。 */
export * from './skills/index.ts'
