/**
 * pdf_compose —— PDF 合成工具：把图片嵌入新 PDF 或合并现有 PDF。
 *
 * 纯 js，依赖 pdf-lib（已在 package.json），不需要外部二进制。
 * 两种用法：images（嵌入图片，每张一页 A4）+ merge（合并现有 PDF）可同时传。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { prepareStaging, stagedMissingHint, writeRefusal } from '../support/staging.ts'
import { ARTIFACTS_DATA_KEY } from '../types.ts'
import type { ToolArtifact, ToolFactory, ToolResult } from '../types.ts'

export const pdfCompose: ToolFactory = (ctx) => ({
  name: 'pdf_compose',
  uiName: '合成 PDF',
  description:
    '把图片嵌入 PDF 或合并现有 PDF。images 数组每图占一页 A4；merge 数组按顺序拼接；可同时传两参数。需要 pdf-lib（已内置于项目）。',
  parameters: {
    type: 'object',
    properties: {
      images: {
        type: 'array',
        items: { type: 'string' },
        description: '可选。图片路径数组（相对工作目录），每图占一页 A4。支持 png/jpg。',
      },
      merge: {
        type: 'array',
        items: { type: 'string' },
        description: '可选。现有 PDF 路径数组（相对工作目录），按顺序合并。',
      },
      output: { type: 'string', default: 'output.pdf', description: '输出文件名，默认 output.pdf' },
    },
    required: ['output'],
  },
  async run(args): Promise<ToolResult> {
    if (!ctx.fs) return { ok: false, content: 'fs 能力未启用。' }

    const images = Array.isArray(args.images)
      ? args.images.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const merge = Array.isArray(args.merge)
      ? args.merge.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const output = typeof args.output === 'string' && args.output.trim() ? args.output.trim() : 'output.pdf'

    if (images.length === 0 && merge.length === 0) {
      return { ok: false, content: 'images 和 merge 至少传一个。' }
    }
    const refusal = await writeRefusal(ctx.fs, output, 'artifact')
    if (refusal !== undefined) return { ok: false, content: refusal }

    // pdf-lib 动态 import（避免未装时启动就炸）
    const mod: any = await import('pdf-lib')
    const { PDFDocument, PageSizes } = mod as typeof import('pdf-lib')

    let pdf
    try {
      pdf = await PDFDocument.create()
    } catch (err: unknown) {
      return { ok: false, content: `pdf-lib 初始化失败：${String(err)}` }
    }

    // 1. 先合并现有 PDF（保持 merge 数组的顺序）
    for (const relPath of merge) {
      try { await ctx.fs.stat(relPath) } catch {
        return { ok: false, content: `PDF 合并失败：读不到 "${relPath}"。${await stagedMissingHint(ctx.fs, relPath)}` }
      }
      const absPath = resolve(ctx.fs.rootDir, relPath)
      let bytes: Uint8Array
      try { bytes = readFileSync(absPath) } catch {
        return { ok: false, content: `PDF 合并失败：读不到 "${relPath}"。` }
      }
      let src
      try { src = await PDFDocument.load(bytes) } catch {
        return { ok: false, content: `PDF 合并失败："${relPath}" 不是有效的 PDF 文件。` }
      }
      const copied = await pdf.copyPages(src, src.getPageIndices())
      copied.forEach((page) => pdf.addPage(page))
    }

    // 2. 再嵌入图片（每图一页 A4）
    for (const relPath of images) {
      try { await ctx.fs.stat(relPath) } catch {
        return { ok: false, content: `图片嵌入失败：读不到 "${relPath}"。${await stagedMissingHint(ctx.fs, relPath)}` }
      }
      const absPath = resolve(ctx.fs.rootDir, relPath)
      let bytes: Uint8Array
      try { bytes = readFileSync(absPath) } catch {
        return { ok: false, content: `图片嵌入失败：读不到 "${relPath}"。` }
      }

      // 按扩展名选 embedJpg / embedPng；两种都不行就返回图片名
      let image
      const ext = relPath.split('.').pop()?.toLowerCase() ?? ''
      try {
        if (ext === 'png') image = await pdf.embedPng(bytes)
        else if (ext === 'jpg' || ext === 'jpeg') image = await pdf.embedJpg(bytes)
        else {
          image = await pdf.embedPng(bytes).catch(() => pdf.embedJpg(bytes))
        }
      } catch {
        return { ok: false, content: `图片嵌入失败："${relPath}" 不是有效的 png 或 jpg。` }
      }

      const page = pdf.addPage(PageSizes.A4)
      const pageW = page.getWidth()
      const pageH = page.getHeight()
      const imgRatio = image.width / image.height
      const pageRatio = pageW / pageH

      let drawW: number
      let drawH: number
      if (imgRatio > pageRatio) {
        drawW = pageW * 0.9
        drawH = drawW / imgRatio
      } else {
        drawH = pageH * 0.9
        drawW = drawH * imgRatio
      }

      page.drawImage(image, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      })
    }

    // 3. 保存
    let pdfBytes: Uint8Array
    try { pdfBytes = await pdf.save() } catch {
      return { ok: false, content: 'PDF 保存失败。' }
    }

    const outAbsPath = resolve(ctx.fs.rootDir, output)
    try {
      await prepareStaging(ctx.fs, output)
      await ctx.fs.writeBinary(output, Buffer.from(pdfBytes).toString('base64'))
    } catch {
      return { ok: false, content: `无法写入 "${output}"。` }
    }

    const pageCount = (pdf as any).getPageCount?.() ?? 0
    const artifact: ToolArtifact = {
      path: outAbsPath,
      kind: 'doc',
      name: output,
      mime: 'application/pdf',
      size: pdfBytes.byteLength,
    }

    const parts: string[] = []
    if (merge.length) parts.push(`${merge.length} 个 PDF 合并`)
    if (images.length) parts.push(`${images.length} 张图片嵌入`)
    return {
      ok: true,
      content: `PDF 合成成功：${output}（共 ${pageCount} 页，${parts.join('、')}）`,
      data: { [ARTIFACTS_DATA_KEY]: [artifact] },
    }
  },
})
