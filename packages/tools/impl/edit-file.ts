/**
 * edit_file —— 对指定路径的文本文件做精确字符串替换。
 *
 * 约束是刻意的：oldString 必须唯一命中，否则拒绝并说明原因。
 * 读-改-写三步都在本工具内完成，模型只需给出「替换前 / 替换后」两段文本。
 *
 * 替换锚定在文件真实内容上，模型写不出它没见过的原文，所以这里允许原地修改已有文件：
 * 整文件覆盖的风险（用自己的想象替换未读部分）不成立。需要对已存在文件整体重写时，
 * 模型应先用 write_file 写到待应用区，再对那份副本用本工具。
 *
 * 所有未改到文件的情况（参数错误、文件不存在、原文不命中或不唯一、写入异常）都返回 ok:false：
 * 「没改成」是否定结果，不能被调用方当成成功（execute_code 依此抛错）。
 */

import { errorMessage } from '@pkg/errors'
import type { ToolFactory } from '../types.ts'

export const editFile: ToolFactory = (ctx) => ({
  name: 'edit_file',
  uiName: '编辑文件',
  description:
    '对工作目录内的文本文件做精确字符串替换（修改文件局部内容，即改文件）：oldString 必须与文件内容逐字符一致（含缩进与换行）且在文件中唯一出现；newString 是替换后的内容。直接作用于 path 指向的文件，包括已存在的文件。改局部内容用它，整体重写用 write_file，新建文件用 write_file。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径（相对工作目录）' },
      oldString: { type: 'string', description: '要替换的原文，必须唯一命中' },
      newString: { type: 'string', description: '替换后的内容；传空串表示删除该段' },
    },
    required: ['path', 'oldString', 'newString'],
  },
  async run(args) {
    const fs = ctx.fs
    if (!fs) return { ok: false, content: 'Tool 未配置文件系统能力' }

    const path = String(args.path ?? '').trim()
    if (!path) return { ok: false, content: 'path 不能为空' }
    if (typeof args.oldString !== 'string' || args.oldString === '') return { ok: false, content: 'oldString 不能为空' }
    if (typeof args.newString !== 'string') return { ok: false, content: 'newString 必须是字符串' }

    const exists = await fs.stat(path).then(() => true).catch(() => false)
    if (!exists) return { ok: false, content: `${path} 不存在；新建文件请用 write_file` }

    let text: string
    try {
      text = await fs.readText(path)
    } catch (error) {
      return { ok: false, content: errorMessage(error) }
    }

    const first = text.indexOf(args.oldString)
    if (first === -1) {
      return { ok: false, content: `未找到 oldString 的精确匹配：请核对空白、缩进与换行（需要完整原文时用 read_file 重新读取）。` }
    }
    if (text.indexOf(args.oldString, first + args.oldString.length) !== -1) {
      return { ok: false, content: `oldString 在文件中出现多次，无法确定修改位置：请补充更多上下文使其唯一。` }
    }

    const updated = `${text.slice(0, first)}${args.newString}${text.slice(first + args.oldString.length)}`
    try {
      await fs.writeText(path, updated)
    } catch (error) {
      return { ok: false, content: errorMessage(error) }
    }

    const line = text.slice(0, first).split(/\r?\n/).length
    return { ok: true, content: `已修改 ${path}（第 ${line} 行）` }
  },
})
