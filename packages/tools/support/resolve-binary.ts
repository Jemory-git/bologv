/**
 * resolveBinary —— 外部二进制路径解析。
 *
 * 职责单一：从 userData/binaries/<name>/ 下找已安装的二进制，返回绝对路径或 null。
 * 系统 PATH 的探测留给 ensure_binary 工具，消费工具拿到 null 时要么直接传给 shell
 * 走 PATH fallback，要么返回"请先 ensure_binary"的结构化提示。
 */

import { join } from 'node:path'
import * as fs from 'node:fs'
import type { ToolRunContext } from '../types.ts'

/** 已知二进制的裸名注册表（不含 .exe）。 */
const EXE_NAMES: Record<string, string> = {
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffprobe',
}

/** 解析 userData/binaries/<name>/ 下的绝对路径；未安装返回 null。 */
export function resolveBinary(ctx: ToolRunContext, name: string): string | null {
  const binariesDir = ctx.systemInfo?.binariesDir
  if (!binariesDir) return null

  const exe = EXE_NAMES[name] ?? name
  const isWin = process.platform === 'win32'
  const exeName = isWin ? `${exe}.exe` : exe
  const localPath = join(binariesDir, name, exeName)

  return fs.existsSync(localPath) ? localPath : null
}
