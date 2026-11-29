/**
 * 内置技能源：随 agent 发布、编译期烘焙进 bundle。
 *
 * 每个技能是 skills/<name>/SKILL.md：frontmatter 声明 name / uiName / description，
 * 正文是给模型看的操作流程。新增内置技能 = 新建目录 + 这里 import 加一行。
 *
 * 外置技能由组合根从用户目录读取，与本文件的内置技能合并成一份目录后注入；
 * 本文件只提供来源，不拼接、不缓存运行时目录。
 */

import { parseSkills } from '@pkg/skills'
import codeReview from './code-review/SKILL.md'
import imageEdit from './image-edit/SKILL.md'
import weeklyReport from './weekly-report/SKILL.md'

/** 内置技能源；.md 由 esbuild text loader 烘焙进 bundle。 */
const sources: readonly string[] = [weeklyReport, imageEdit, codeReview]

/** 解析在模块初始化时完成：格式错误启动即暴露，而不是等模型调用才报错。 */
export const builtinSkills = parseSkills(sources)
