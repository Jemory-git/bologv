/**
 * write_file —— 在工作目录内新建文件，或整体重写已有文件的文本内容。
 *
 * 不覆盖：目标已存在时直接拒绝，说明原因并给出待应用区落点（<workingDir>/.bologv/staging/<相对路径>），
 * 由模型决定下一步。工具不会把内容写到别处——读到的、写到的，始终是参数指定的路径。
 *
 * 所有未写入的情况（参数错误、拒绝覆盖、写入异常）都返回 ok:false：
 * 拒绝是「没写成」的否定结果，不能被调用方当成成功（execute_code 依此抛错）。
 */

import { errorMessage } from '@pkg/errors'
import { prepareStaging, writeRefusal } from '../support/staging.ts'
import type { ToolFactory } from '../types.ts'

export const writeFile: ToolFactory = (ctx) => ({
  name: 'write_file',
  uiName: '写入文件',
  description:
    '写文件：新建文件或整体重写文本内容（UTF-8，父目录自动创建）。目标已存在时不覆盖，直接拒绝并返回待应用区落点 .bologv/staging/<路径>，需要生成待应用版本就写到该路径。只修改局部内容请用 edit_file。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径（相对工作目录）' },
      content: { type: 'string', description: '完整文件内容；传空串表示清空文件' },
    },
    required: ['path', 'content'],
  },
  async run(args) {
    const fs = ctx.fs
    if (!fs) return { ok: false, content: 'Tool 未配置文件系统能力' }

    const path = String(args.path ?? '').trim()
    if (!path) return { ok: false, content: 'path 不能为空' }
    if (typeof args.content !== 'string') return { ok: false, content: 'content 必须是字符串' }

    const refusal = await writeRefusal(fs, path, 'text')
    if (refusal !== undefined) return { ok: false, content: refusal }

    try {
      await prepareStaging(fs, path)
      await fs.writeText(path, args.content)
    } catch (error) {
      return { ok: false, content: errorMessage(error) }
    }
    return { ok: true, content: `已写入 ${path}（${args.content.length} 字符）` }
  },
})
