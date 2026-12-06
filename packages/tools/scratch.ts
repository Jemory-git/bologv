/**
 * 会话暂存能力工厂：构造 ToolScratchApi。
 *
 * 与 fs 沙箱的区别只在「根」：fs 根是项目目录（用户的代码），
 * scratch 根是会话目录下的 scratch/（应用自己的数据）。越界规则复用 paths.ts，
 * 因此两个可写区各有明确边界，不会因为「都在磁盘上」而互相穿透。
 *
 * 根在每次操作时解析：切换会话/项目后无需重启，即刻指向新会话的暂存目录。
 */

import { spawn } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import { resolveWithin } from './paths.ts'
import type { ShellResult, ToolScratchApi } from './types.ts'

/** 越界报错文案中的边界名。 */
const LABEL = '暂存目录'

/** run 默认超时（毫秒）。 */
const DEFAULT_RUN_TIMEOUT = 60_000
/** run 单路输出字符预算，超出截断，防止撑爆 context。 */
const MAX_RUN_OUTPUT = 16_000

export function buildScratchApi(resolveDir: () => Promise<string | null>): ToolScratchApi {
  /** 取当前会话的暂存根；没有活跃会话时明确报错，而不是退化成某个默认目录。 */
  async function requireDir(): Promise<string> {
    const dir = await resolveDir()
    if (dir === null) throw new Error('当前没有活跃会话，无法使用会话暂存目录')
    return resolve(dir)
  }

  return {
    dir: resolveDir,

    async write(relPath, content) {
      const root = await requireDir()
      const absolute = resolveWithin(root, relPath, LABEL)
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, content, 'utf-8')
      return absolute
    },

    async read(relPath) {
      const root = await requireDir()
      return readFile(resolveWithin(root, relPath, LABEL), 'utf-8')
    },

    async list() {
      const root = await requireDir()
      const entries = await readdir(root, { withFileTypes: true })
      return entries.map((entry) => ({ name: entry.name, isDir: entry.isDirectory() }))
    },

    async run(relPath, args = [], options = {}) {
      const root = await requireDir()
      const absolute = resolveWithin(root, relPath, LABEL)
      const timeoutMs = options?.timeoutMs ?? DEFAULT_RUN_TIMEOUT

      // .py 走 PATH 的 python；JS 系用 Electron 内置 Node（ELECTRON_RUN_AS_NODE），零外部依赖。
      // 不经过 shell：脚本路径与参数作为独立 argv 传递，天然免疫引号/空格转义问题。
      if (extname(absolute).toLowerCase() === '.py') {
        return spawnCollect('python', [absolute, ...args], { cwd: root, timeoutMs, env: process.env })
      }
      return spawnCollect(process.execPath, [absolute, ...args], {
        cwd: root,
        timeoutMs,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      })
    },
  }
}

// —— 进程执行 ——

/** 启动子进程并收集输出；超时 kill（退出码 124），启动失败归入 stderr（退出码 1）。 */
function spawnCollect(
  command: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<ShellResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      stderr += `\n执行超时（${opts.timeoutMs}ms），已终止`
      child.kill()
      finish(124)
    }, opts.timeoutMs)

    function finish(exitCode: number): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ stdout: truncate(stdout), stderr: truncate(stderr), exitCode })
    }

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => { stderr += `\n${error.message}`; finish(1) })
    child.on('close', (code) => finish(code ?? 0))
  })
}

function truncate(text: string): string {
  return text.length > MAX_RUN_OUTPUT ? `${text.slice(0, MAX_RUN_OUTPUT)}\n…（输出过长已截断）` : text
}
