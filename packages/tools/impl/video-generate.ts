/**
 * video_generate —— 视频生成工具：把帧图片序列合成为视频。
 *
 * ffmpeg 必须可用：先 resolveBinary 查 userData/binaries/，拿到绝对路径后传给 shell。
 * 找不到时返回结构化提示，让模型调 ensure_binary 安装，而不是假装成功。
 *
 * 落盘结果按 ARTIFACTS_DATA_KEY 上报，UI 把视频作为「本轮产出」展示。
 */

import { resolve } from 'node:path'
import { resolveBinary } from '../support/resolve-binary.ts'
import { prepareStaging, stagedMissingHint, writeRefusal } from '../support/staging.ts'
import { ARTIFACTS_DATA_KEY } from '../types.ts'
import { closeProgressFile, openProgressFile, renderProgress, watchProgress } from '../support/ffmpeg-progress.ts'
import type { ToolArtifact, ToolFactory, ToolResult } from '../types.ts'

export const videoGenerate: ToolFactory = (ctx) => ({
  name: 'video_generate',
  uiName: '生成视频',
  description:
    '把一组帧图片（按文件名字典序即时间序）合成为视频。可选叠加背景音频。输出保存到工作目录根。需要 ffmpeg；首次使用前调 ensure_binary({name:"ffmpeg", action:"check"}) 确认可用。',
  parameters: {
    type: 'object',
    properties: {
      framesDir: {
        type: 'string',
        description: '帧图片所在目录（相对工作目录），如 "my-frames/"。文件按字典序即时间序，推荐用 0001.png、0002.png 这样的命名。',
      },
      fps: {
        type: 'integer',
        minimum: 1,
        default: 30,
        description: '帧率，默认 30。',
      },
      width: {
        type: 'integer',
        minimum: 1,
        description: '可选。输出宽度；不传则沿用帧图片原始尺寸。',
      },
      height: {
        type: 'integer',
        minimum: 1,
        description: '可选。输出高度；不传则沿用帧图片原始尺寸。须与 width 同时给出。',
      },
      audio: {
        type: 'string',
        description: '可选。背景音频文件路径（相对工作目录）。时长比视频短时音频循环；比视频长时自动截断。',
      },
      output: {
        type: 'string',
        default: 'output.mp4',
        description: '输出文件名，如 "intro.mp4"。默认 output.mp4。',
      },
    },
    required: ['framesDir'],
  },
  async run(args, execution): Promise<ToolResult> {
    // 1. ffmpeg 探测
    const ffmpegPath = resolveBinary(ctx, 'ffmpeg')
    if (!ffmpegPath) {
      return {
        ok: false,
        content: 'ffmpeg 未安装。请先调用 ensure_binary({name:"ffmpeg", action:"check"}) 确认，缺失则 install。',
      }
    }

    if (!ctx.shell) return { ok: false, content: 'shell 能力未启用，无法执行 ffmpeg。' }
    if (!ctx.fs) return { ok: false, content: 'fs 能力未启用，无法验证输入文件。' }

    // 2. 参数解析
    const framesDir = typeof args.framesDir === 'string' ? args.framesDir.trim() : ''
    if (!framesDir) return { ok: false, content: 'framesDir 不能为空' }

    const fpsRaw = args.fps as unknown
    const wRaw = args.width as unknown
    const hRaw = args.height as unknown
    const fps = Number.isInteger(fpsRaw) && (fpsRaw as number) > 0 ? (fpsRaw as number) : 30
    const width = Number.isInteger(wRaw) && (wRaw as number) > 0 ? (wRaw as number) : undefined
    const height = Number.isInteger(hRaw) && (hRaw as number) > 0 ? (hRaw as number) : undefined
    const audio = typeof args.audio === 'string' && args.audio.trim() ? args.audio.trim() : undefined
    const output = typeof args.output === 'string' && args.output.trim() ? args.output.trim() : 'output.mp4'

    if ((width !== undefined) !== (height !== undefined)) {
      return { ok: false, content: 'width 和 height 必须同时给出，不能只传一个。' }
    }
    const refusal = await writeRefusal(ctx.fs, output, 'artifact')
    if (refusal !== undefined) return { ok: false, content: refusal }

    // 3. 验证 framesDir 存在且有图片
    let framePattern: string
    let frameCount = 0
    try {
      const entries = await ctx.fs.listDir(framesDir)
      const imgs = entries.filter((e) => !e.isDir && /\.(png|jpg|jpeg|webp|bmp)$/i.test(e.name)).sort()
      if (imgs.length === 0) return { ok: false, content: `目录 "${framesDir}" 下没有找到图片文件。` }
      frameCount = imgs.length
      // 取第一张帧文件的序号位数和格式（ffmpeg %04d 形式）
      const first = imgs[0]!.name
      const match = first.match(/^(\d+)\.(png|jpg|jpeg|webp|bmp)$/i)
      if (!match) {
        return { ok: false, content: `帧文件名必须是纯数字序号加扩展名（如 0001.png），当前 "${first}" 不符合。` }
      }
      const pad = match[1]!.length
      const ext = match[2]!.toLowerCase().replace('jpeg', 'jpg')
      framePattern = `${framesDir}/%0${pad}d.${ext}`
    } catch {
      return { ok: false, content: `无法读取目录 "${framesDir}"：检查路径是否存在。${await stagedMissingHint(ctx.fs, framesDir)}` }
    }

    // 4. 验证音频（如有）
    if (audio) {
      try {
        await ctx.fs.stat(audio)
      } catch {
        return { ok: false, content: `音频文件 "${audio}" 不存在。${await stagedMissingHint(ctx.fs, audio)}` }
      }
    }

    // 5. 组装 ffmpeg 命令
    // 用双引号包裹所有路径，避免包含空格时崩溃。Path separator 用正斜杠兼容 Git Bash。
    const outFullPath = resolve(ctx.fs.rootDir, output).replace(/\\/g, '/')
    await prepareStaging(ctx.fs, output)
    const framesFullPath = resolve(ctx.fs.rootDir, framePattern).replace(/\\/g, '/')
    const cmdParts: string[] = [
      `"${ffmpegPath.replace(/\\/g, '/')}"`,
      '-y',
      '-framerate', String(fps),
      '-i', `"${framesFullPath}"`,
    ]

    if (audio) {
      const audioFullPath = resolve(ctx.fs.rootDir, audio).replace(/\\/g, '/')
      cmdParts.push('-stream_loop', '-1', '-i', `"${audioFullPath}"`)
    }

    cmdParts.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
    if (width && height) {
      cmdParts.push('-s', `${width}x${height}`)
    }

    if (audio) {
      cmdParts.push('-c:a', 'aac', '-shortest', '-map', '0:v', '-map', '1:a')
    }

    // 进度旁路：输出时长 = 帧数 / fps，总量可知，因此能给出真实百分比。
    const totalSeconds = frameCount / fps
    const progressFile = await openProgressFile(ctx.scratch)
    if (progressFile !== undefined) cmdParts.push('-progress', `"${progressFile.replace(/\\/g, '/')}"`)

    cmdParts.push(`"${outFullPath}"`)

    const cmd = cmdParts.join(' ')

    // 6. 执行
    execution?.report({ activity: 'render', detail: output })
    const stopWatching = progressFile === undefined ? undefined : watchProgress(progressFile, (seconds) => {
      execution?.report({ activity: 'render', detail: output, progress: renderProgress(seconds, totalSeconds) })
    })

    let result
    try {
      result = await ctx.shell.exec(cmd, { timeoutMs: 120_000, execution })
    } catch (err: any) {
      return { ok: false, content: `执行失败：${err?.message ?? err}` }
    } finally {
      stopWatching?.()
      await closeProgressFile(progressFile)
    }

    if (result.exitCode !== 0) {
      const tail = (result.stderr || result.stdout || '').split('\n').slice(-10).join('\n').trim()
      return { ok: false, content: `ffmpeg 执行失败（exit ${result.exitCode}）：\n${tail}` }
    }

    // 7. 产出物上报
    const artifact: ToolArtifact = {
      path: outFullPath,
      kind: 'video',
      name: output,
      mime: 'video/mp4',
      size: 0, // ffmpeg 输出后 size 用 stat 补，跳过也不影响
    }
    try {
      const st = await ctx.fs.stat(output)
      artifact.size = st.size
    } catch { /* ignore */ }

    return {
      ok: true,
      content: `视频合成成功：${output}（${fps} fps${width ? `，${width}x${height}` : ''}${audio ? '，含音频' : ''}）\n路径：${outFullPath}`,
      data: { [ARTIFACTS_DATA_KEY]: [artifact] },
    }
  },
})
