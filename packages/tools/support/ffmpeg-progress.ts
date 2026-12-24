/**
 * ffmpeg 进度旁路：`-progress <file>` 把 kv 块追加进文件，这里定时读取最后一块。
 *
 * 为什么不用 stdout 流式：shell 能力是「跑完再取输出」，为进度改造它会波及所有命令与超时/截断语义；
 * 进度文件是纯旁路——工具自己指定路径、用完即删，对沙箱与既有行为零侵入。
 */

import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolProgress, ToolScratchApi } from '../types.ts'

const POLL_INTERVAL_MS = 500

/** 在会话暂存目录里预留进度文件；没有暂存目录时返回 undefined（调用方跳过进度）。 */
export async function openProgressFile(scratch: ToolScratchApi | undefined): Promise<string | undefined> {
  if (scratch === undefined) return undefined
  const dir = await scratch.dir().catch(() => null)
  return dir === null ? undefined : join(dir, `ffmpeg-${process.pid}-${Date.now()}.progress`)
}

/** 删除进度文件；失败不影响主流程。 */
export async function closeProgressFile(file: string | undefined): Promise<void> {
  if (file === undefined) return
  await rm(file, { force: true }).catch(() => undefined)
}

/** 轮询进度文件，把已处理秒数回调出去；返回停止函数（调用后不再回调）。 */
export function watchProgress(file: string, onSeconds: (seconds: number) => void): () => void {
  let stopped = false
  let last = -1

  const timer = setInterval(() => {
    if (stopped) return
    void readFile(file, 'utf8')
      .then((text) => {
        if (stopped) return
        const seconds = parseProcessedSeconds(text)
        if (seconds === undefined || seconds === last) return
        last = seconds
        onSeconds(seconds)
      })
      .catch(() => undefined) // 文件尚未创建：下个周期再读
  }, POLL_INTERVAL_MS)

  return () => {
    stopped = true
    clearInterval(timer)
  }
}

/**
 * 取进度文件里最后一个时间点。
 * 优先 out_time_us：ffmpeg 的 out_time_ms 实际也是微秒（历史 bug），单位不可信，不解析它。
 */
export function parseProcessedSeconds(text: string): number | undefined {
  let seconds: number | undefined
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const micros = /^out_time_us=(\d+)$/.exec(line)
    if (micros !== null) {
      seconds = Number(micros[1]) / 1_000_000
      continue
    }
    const clock = /^out_time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(line)
    if (clock !== null) {
      seconds = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
    }
  }
  return seconds
}

/** 组进度载荷：总量可知给 ratio，不可知只给已处理时长（不编百分比）。 */
export function renderProgress(seconds: number, totalSeconds?: number): ToolProgress {
  const done = formatDuration(seconds)
  if (totalSeconds === undefined || totalSeconds <= 0) return { text: `已处理 ${done}` }
  return { ratio: Math.min(1, seconds / totalSeconds), text: `${done} / ${formatDuration(totalSeconds)}` }
}

/** 秒 → mm:ss（超过一小时给 hh:mm:ss）。 */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(rest).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}
