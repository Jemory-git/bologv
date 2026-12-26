/**
 * video_transcode —— 视频格式/尺寸转换工具。
 *
 * 转码 / 压缩 / 裁剪统一入口：参数全部可选，只传了你要改的维度。
 * 依赖 ffmpeg（与 video_generate 共用 ensure_binary 链路）。
 */

import { resolve } from 'node:path'
import { resolveBinary } from '../support/resolve-binary.ts'
import { prepareStaging, stagedMissingHint, writeRefusal } from '../support/staging.ts'
import { ARTIFACTS_DATA_KEY } from '../types.ts'
import { closeProgressFile, openProgressFile, renderProgress, watchProgress } from '../support/ffmpeg-progress.ts'
import type { ToolArtifact, ToolFactory, ToolResult } from '../types.ts'

export const videoTranscode: ToolFactory = (ctx) => ({
  name: 'video_transcode',
  uiName: '视频转码',
  description:
    '视频格式/尺寸转换。输入输出均为工作目录相对路径。常见用法：压缩、改尺寸、换容器格式（mp4/webm）。需要 ffmpeg；首次使用前调 ensure_binary({name:"ffmpeg", action:"check"})。',
  parameters: {
    type: 'object',
    properties: {
      input: { type: 'string', description: '输入视频文件路径（相对工作目录）' },
      output: { type: 'string', description: '输出文件路径（相对工作目录）' },
      width: { type: 'integer', description: '可选。目标宽度' },
      height: { type: 'integer', description: '可选。目标高度；须与 width 同时给出' },
      fps: { type: 'integer', minimum: 1, description: '可选。目标帧率' },
      bitrate: {
        type: 'string',
        description: '可选。视频码率，如 "2M"、"500k"。不传沿用原码率。',
      },
      format: {
        type: 'string',
        enum: ['mp4', 'webm'],
        description: '可选。输出容器格式。mp4 默认 h264+aac，webm 默认 vp8+vorbis。',
      },
    },
    required: ['input', 'output'],
  },
  async run(args, execution): Promise<ToolResult> {
    const ffmpegPath = resolveBinary(ctx, 'ffmpeg')
    if (!ffmpegPath) {
      return {
        ok: false,
        content: 'ffmpeg 未安装。请先 ensure_binary({name:"ffmpeg", action:"install"})。',
      }
    }
    if (!ctx.shell) return { ok: false, content: 'shell 能力未启用。' }
    if (!ctx.fs) return { ok: false, content: 'fs 能力未启用。' }

    const input = typeof args.input === 'string' ? args.input.trim() : ''
    const output = typeof args.output === 'string' ? args.output.trim() : ''
    if (!input || !output) return { ok: false, content: 'input 和 output 都不能为空。' }

    // 验证输入
    try { await ctx.fs.stat(input) } catch { return { ok: false, content: `输入文件 "${input}" 不存在。${await stagedMissingHint(ctx.fs, input)}` } }
    const refusal = await writeRefusal(ctx.fs, output, 'artifact')
    if (refusal !== undefined) return { ok: false, content: refusal }

    const wRaw = args.width as unknown
    const hRaw = args.height as unknown
    const fpsRaw = args.fps as unknown
    const width = Number.isInteger(wRaw) && (wRaw as number) > 0 ? (wRaw as number) : undefined
    const height = Number.isInteger(hRaw) && (hRaw as number) > 0 ? (hRaw as number) : undefined
    const fps = Number.isInteger(fpsRaw) && (fpsRaw as number) > 0 ? (fpsRaw as number) : undefined
    const bitrate = typeof args.bitrate === 'string' && args.bitrate.trim() ? args.bitrate.trim() : undefined
    const format = args.format as string | undefined

    if ((width !== undefined) !== (height !== undefined)) {
      return { ok: false, content: 'width 和 height 必须同时给出。' }
    }

    // 组装命令
    const inPath = resolve(ctx.fs.rootDir, input).replace(/\\/g, '/')
    const outPath = resolve(ctx.fs.rootDir, output).replace(/\\/g, '/')
    await prepareStaging(ctx.fs, output)

    const parts: string[] = [
      `"${ffmpegPath.replace(/\\/g, '/')}"`,
      '-y',
      '-i', `"${inPath}"`,
    ]

    if (fps) parts.push('-r', String(fps))
    if (width && height) parts.push('-s', `${width}x${height}`)

    // codec 按 format 走默认
    if (format === 'webm') {
      parts.push('-c:v', 'libvpx', '-c:a', 'libvorbis', '-pix_fmt', 'yuv420p')
    } else {
      parts.push('-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p')
    }

    if (bitrate) parts.push('-b:v', bitrate)

    // 进度旁路：ffmpeg 把 kv 块写进暂存目录，工具侧轮询换算成「已处理时长」。
    // 转码拿不到总时长（未安装 ffprobe），因此只报已处理时间，不编百分比。
    const progressFile = await openProgressFile(ctx.scratch)
    if (progressFile !== undefined) parts.push('-progress', `"${progressFile.replace(/\\/g, '/')}"`)

    parts.push(`"${outPath}"`)

    execution?.report({ activity: 'render', detail: output })
    const stopWatching = progressFile === undefined ? undefined : watchProgress(progressFile, (seconds) => {
      execution?.report({ activity: 'render', detail: output, progress: renderProgress(seconds) })
    })

    let result
    try {
      result = await ctx.shell.exec(parts.join(' '), { timeoutMs: 300_000, execution })
    } catch (err: any) {
      return { ok: false, content: `执行失败：${err?.message ?? err}` }
    } finally {
      stopWatching?.()
      await closeProgressFile(progressFile)
    }

    if (result.exitCode !== 0) {
      const tail = (result.stderr || '').split('\n').slice(-10).join('\n').trim()
      return { ok: false, content: `ffmpeg 执行失败（exit ${result.exitCode}）：\n${tail}` }
    }

    const artifact: ToolArtifact = {
      path: outPath,
      kind: 'video',
      name: output,
      mime: format === 'webm' ? 'video/webm' : 'video/mp4',
      size: 0,
    }
    try { const st = await ctx.fs.stat(output); artifact.size = st.size } catch { /* ignore */ }

    const dims = width ? `${width}x${height}` : '原始尺寸'
    const fpsStr = fps ? `，${fps} fps` : ''
    return {
      ok: true,
      content: `转码成功：${output}（${dims}${fpsStr}${bitrate ? `，码率 ${bitrate}` : ''}${format ? `，${format}` : ''}）`,
      data: { [ARTIFACTS_DATA_KEY]: [artifact] },
    }
  },
})
