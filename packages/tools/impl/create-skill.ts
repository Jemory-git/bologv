/**
 * create_skill —— 把一段可复用的流程固化为本机 skill。
 *
 * 为什么要一个有副作用的写入工具，而不是「提案卡 + 审批接口」：
 * 提议、改稿、批准都发生在对话里，用户的口头确认就是授权，
 * 因此不需要额外的事件类型与审批端点——工具只负责最后一步落盘。
 *
 * 纪律分层（同一政策不在多处重写）：
 *   - 授权（写入前须已获用户明确同意）是跨工具的全局政策，写在系统宪法「授权与操作分级」，这里只留引用；
 *   - 「只新建不覆盖」与归属默认值只跟本工具有关，写在 description；
 *   - 「什么值得沉淀」是判断标准，写在 prompt（rules.md）。
 */

import { errorMessage } from '@pkg/errors'
import { SKILL_LIMITS, SKILL_NAME_PATTERN } from '@pkg/skills'
import type { ToolFactory } from '../types.ts'

export const createSkill: ToolFactory = (ctx) => ({
  name: 'create_skill',
  uiName: '创建 skill',
  description: `把一段可复用的流程固化为 skill；重启后仍在，下一轮起可被 load_skill 加载。

写入前须已获用户明确同意（见系统宪法「授权与操作分级」）。
只能新建：同名已存在会被拒绝——不要换名硬写，先与用户确认名称或告知已有该 skill。
归属默认是当前 agent；只有用户明确要求「给所有 agent 用」时才传 owner: "shared"。`,
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: `skill 名，kebab-case（小写字母、数字、连字符），不超过 ${SKILL_LIMITS.name} 字符；模型之后按这个名字引用它`,
      },
      uiName: { type: 'string', description: `面向用户的短名称，不超过 ${SKILL_LIMITS.uiName} 字符` },
      description: { type: 'string', description: `一句话说明适用场景（单行），不超过 ${SKILL_LIMITS.description} 字符` },
      body: {
        type: 'string',
        description: `skill 正文：写给模型看的触发条件、步骤、判断标准与交付方式，不超过 ${SKILL_LIMITS.body} 字符`,
      },
      owner: {
        type: 'string',
        enum: ['self', 'shared'],
        description: '可选。self 写入当前 agent 的私有区（默认）；shared 写入公共区，所有 agent 可见',
      },
    },
    required: ['name', 'uiName', 'description', 'body'],
  },
  // 常驻：自发沉淀发生在任务中途，模型不会为此先去 query_capabilities 找工具。
  favoriteEditable: false,
  fixedFavorite: true,
  async run(args, execution) {
    const skills = ctx.skills
    if (skills === undefined) return { ok: false, content: '当前环境没有可用的 skill 目录，无法创建。' }
    if (execution === undefined) return { ok: false, content: '缺少执行上下文，无法确定本次运行的 agent。' }

    const name = text(args.name)
    const uiName = text(args.uiName)
    const description = text(args.description)
    const body = text(args.body)
    const problems = validate({ name, uiName, description, body })
    if (problems.length > 0) return { ok: false, content: `参数不合法，未写入：\n- ${problems.join('\n- ')}` }

    // 只新建不覆盖：既有 skill 一律让模型回到对话里与用户确认，不给「换名硬写」的余地。
    if (skills.exists(name)) {
      return { ok: false, content: `已存在同名 skill「${name}」，未写入。请与用户确认改用其他名称，或直接告知用户已有该 skill。` }
    }

    // 「本 agent」由执行上下文给出：工具不读任何活跃会话状态。
    const owner = args.owner === 'shared' ? 'shared' : execution.agentId
    try {
      const dir = await skills.create({ name, uiName, description, body }, owner)
      const scope = owner === 'shared' ? '公共，所有 agent 可见' : `归属 ${owner}，仅该 agent 可见`
      return { ok: true, content: `已创建 skill「${name}」（${scope}）。\n目录：${dir}\n可在 skill 面板查看；下一轮起 load_skill 即可加载。` }
    } catch (error) {
      return { ok: false, content: `创建失败：${errorMessage(error)}` }
    }
  },
})

/** 参数取值统一转成去空白字符串，避免模型传 null / 数字。 */
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 字段规则与 HTTP 写入同一组上限，保证两条入口不会各自为政。 */
function validate(fields: { name: string; uiName: string; description: string; body: string }): string[] {
  const problems: string[] = []
  if (!SKILL_NAME_PATTERN.test(fields.name) || fields.name.length > SKILL_LIMITS.name) {
    problems.push(`name 必须是 kebab-case（小写字母、数字、连字符），不超过 ${SKILL_LIMITS.name} 字符`)
  }
  if (fields.uiName === '') problems.push('uiName 不能为空')
  else if (fields.uiName.length > SKILL_LIMITS.uiName) problems.push(`uiName 不能超过 ${SKILL_LIMITS.uiName} 字符`)

  if (fields.description === '') problems.push('description 不能为空')
  else if (fields.description.includes('\n')) problems.push('description 必须是单行文本')
  else if (fields.description.length > SKILL_LIMITS.description) {
    problems.push(`description 不能超过 ${SKILL_LIMITS.description} 字符`)
  }

  if (fields.body === '') problems.push('body 不能为空')
  else if (fields.body.length > SKILL_LIMITS.body) problems.push(`body 不能超过 ${SKILL_LIMITS.body} 字符`)

  return problems
}
