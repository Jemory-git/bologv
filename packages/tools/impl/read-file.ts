/**
 * read_file —— 读取文本文件内容，按行号返回片段。
 *
 * 两条读取路线，由路径形态决定，模型无需额外参数：
 *   - 绝对路径：走 ctx.referenceReader，读本机任意位置的文档（参考文件就是绝对路径）；
 *   - 相对路径：走工作目录沙箱，读工作目录内的文件（find_files/grep_files 返回的是相对路径）；
 *     该路径在待应用区另有副本时只在末尾附一行位置提示，不替换读取内容。
 * 分段读取：默认前 400 行，offset 续读，避免大文件一次性灌满 context。
 * 内容作为 tool/result 记录，不可变——原文件后续变更不影响历史。
 */

import { isAbsolute, relative, resolve } from 'node:path'
import { errorMessage } from '@pkg/errors'
import { isInside } from '../support/paths.ts'
import { stagedCopyExists, stagingPath } from '../support/staging.ts'
import type { ToolFactory, ToolRunContext } from '../types.ts'

const DEFAULT_LIMIT = 400
const HARD_LIMIT = 2000
/** 单次输出字符预算：行数上限之外的第二道闸，防止超长行撑爆 context。 */
const MAX_OUTPUT_CHARS = 16_000

type ReadOutcome = { text: string } | { error: string }

export const readFile: ToolFactory = (ctx) => ({
  name: 'read_file',
  uiName: '读取文件',
  description:
    '读取文本文件。默认返回带行号前缀的片段（方便引用行号）；传 raw:true 返回纯文本（不带行号前缀与续读提示，适合在 execute_code 等代码中程序化处理）。路径为绝对路径时读取本机任意位置的文档（参考文件用此法）；为相对路径时读取工作目录内的文件（find_files/grep_files 返回的就是相对路径）。默认从第 1 行起返回 400 行；文件更长时按返回末尾提示的 offset 续读。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径：工作目录内用相对路径，其他位置用绝对路径' },
      offset: { type: 'integer', description: '可选。起始行号，从 1 开始（默认 1）' },
      limit: { type: 'integer', description: `可选。本次最多读取的行数（默认 ${DEFAULT_LIMIT}，上限 ${HARD_LIMIT}）` },
      raw: { type: 'boolean', description: '可选。true 时返回纯文本（不带行号前缀、不带人类可读续读提示），适合在代码中 split/统计；默认 false' },
    },
    required: ['path'],
  },
  // 框架级：始终启用、强制 favorite，确保模型随时能读引用文档与工作目录文件。
  disableable: false,
  favoriteEditable: false,
  fixedFavorite: true,
  async run(args) {
    const path = String(args.path ?? '').trim()
    if (!path) return { ok: false, content: 'path 不能为空' }

    const outcome = await readByPath(ctx, path)
    if ('error' in outcome) return { ok: false, content: outcome.error }
    if (outcome.text === '') return { ok: true, content: `文件为空：${path}` }

    const lines = outcome.text.split(/\r?\n/)
    // 结尾换行产生的空串不计入行数，避免多报一行。
    const total = lines.at(-1) === '' ? lines.length - 1 : lines.length

    const rawOffset = Number(args.offset ?? 1)
    const offset = Number.isFinite(rawOffset) && rawOffset >= 1 ? Math.trunc(rawOffset) : 1
    if (offset > total) return { ok: false, content: `offset 超出文件行数：共 ${total} 行` }

    const rawLimit = Number(args.limit ?? DEFAULT_LIMIT)
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(Math.trunc(rawLimit), HARD_LIMIT)
      : DEFAULT_LIMIT
    const slice = lines.slice(offset - 1, offset - 1 + limit)

    // content：普通调用按 raw 参数渲染（raw 给代码、默认带行号）。
    // structured：始终为 raw 原文，execute_code 沙箱优先取它——代码场景里免解析、免记 raw 参数。
    const raw = renderRaw(slice, offset, total)
    const body = args.raw === true ? raw : renderNumbered(slice, offset, total)
    return { ok: true, content: `${body}${await stagedNotice(ctx, path)}`, data: { structured: raw } }
  },
})

// —— 渲染 ——

/**
 * raw 模式：原始行直接用换行拼接，无行号前缀、无人类可读提示。
 * 截断/未读完用哨兵行标记，模型在代码里可检测后处理：
 *   - 末尾出现 `__TRUNCATED__`：超出字符预算，最后一行可能不完整
 *   - 末尾出现 `__MORE__ offset=N`：达到行数上限，从 offset 续读
 * 两者都出现时只标记 TRUNCATED（内容已不完整，续读无意义）。
 */
function renderRaw(slice: readonly string[], offset: number, total: number): string {
  const body = slice.join('\n')
  if (body.length > MAX_OUTPUT_CHARS) {
    return `${body.slice(0, MAX_OUTPUT_CHARS)}\n__TRUNCATED__`
  }
  const lastShown = offset + slice.length - 1
  if (lastShown >= total) return body
  return `${body}\n__MORE__ offset=${lastShown + 1}`
}

/** 默认模式：每行加行号前缀，超出字符预算时逐行截断；未读完给自然语言续读提示。 */
function renderNumbered(slice: readonly string[], offset: number, total: number): string {
  const width = String(offset + slice.length - 1).length

  let body = ''
  let shown = 0
  for (const line of slice) {
    const rendered = `${String(offset + shown).padStart(width)}| ${line}`
    if (body.length + rendered.length + 1 > MAX_OUTPUT_CHARS) {
      // 极端情况：首行本身就超过字符预算，至少给出截断后的第一行，避免返回空内容。
      if (shown === 0) {
        body = `${rendered.slice(0, MAX_OUTPUT_CHARS)}…\n`
        shown = 1
      }
      break
    }
    body += `${rendered}\n`
    shown += 1
  }

  const lastShown = offset + shown - 1
  if (lastShown >= total) return body.trimEnd()
  return `${body.trimEnd()}\n（文件共 ${total} 行，本次显示第 ${offset}-${lastShown} 行；继续读取请传 offset=${lastShown + 1}）`
}

/** 按路径形态选择读取能力；错误转成模型可读文案，不向上抛（调用方按 ok:false 回灌）。 */
async function readByPath(ctx: ToolRunContext, path: string): Promise<ReadOutcome> {
  if (isAbsolute(path)) {
    if (!ctx.referenceReader) return { error: 'Tool 未配置参考文件读取能力' }
    try {
      const text = await ctx.referenceReader.readText(path)
      return text === null ? { error: `文件不可读取（不存在、非文本或为空）：${path}` } : { text }
    } catch (error) {
      return { error: errorMessage(error) }
    }
  }

  // 相对路径：走工作目录沙箱，读该路径本身（find_files/grep_files 返回的是相对路径）。
  if (!ctx.fs) return { error: 'Tool 未配置文件系统能力' }
  try {
    return { text: await ctx.fs.readText(path) }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

/**
 * 该路径在待应用区另有副本时的提示行：只告知位置，不替换内容——
 * 模型要求读哪份就读哪份，换成另一份属于暗中改源。
 * 绝对路径落在工作目录内时折算成相对路径再查，保证同一文件的两种读法提示一致。
 */
async function stagedNotice(ctx: ToolRunContext, path: string): Promise<string> {
  if (ctx.fs === undefined) return ''
  const relPath = toWorkspaceRelative(ctx.fs.rootDir, path)
  if (relPath === undefined) return ''
  if (!(await stagedCopyExists(ctx.fs, relPath))) return ''
  return `\n（提示：该路径在待应用区另有版本 ${stagingPath(relPath)}，如需查看请直接读该路径）`
}

/** 把工作目录内的绝对路径折算成相对路径；目录外的绝对路径返回 undefined。 */
function toWorkspaceRelative(rootDir: string, path: string): string | undefined {
  if (!isAbsolute(path)) return path
  const absolute = resolve(path)
  if (!isInside(rootDir, absolute)) return undefined
  const rel = relative(rootDir, absolute)
  return rel === '' ? undefined : rel
}
