/**
 * Tool 运行时能力工厂：构造 ToolFsApi / ToolShellApi。
 *
 * 所有能力都有沙箱/安全约束：
 *   - fs：只允许读写 rootDir 之内，超出路径直接报错
 *   - shell：以 rootDir 为工作目录执行，默认 30s 超时，输出截断 20KB；
 *     进程权限与用户本机一致（可自行 cd），仅通过 BLG_SCRATCH_DIR 告知会话暂存目录
 */

import { resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { readFile, realpath, stat, writeFile, mkdir, readdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { isInside, resolveWithin } from './paths.ts'
import { resolveShell } from './shell.ts'
import type { ToolFsApi, ToolShellApi } from './types.ts'

const MAX_FILE_BYTES = 2 * 1024 * 1024     // 2MB
const MAX_SHELL_CAPTURE = 4 * 1024 * 1024  // maxBuffer：兜住意外的大输出，超过即终止子进程
const MAX_SHELL_HEAD = 12 * 1024           // 回灌时保留的头部长度（命令回显、开头结论）
const MAX_SHELL_TAIL = 8 * 1024            // 回灌时保留的尾部长度（错误摘要、统计行）
const MAX_SHELL_OUTPUT = MAX_SHELL_HEAD + MAX_SHELL_TAIL
const DEFAULT_SHELL_TIMEOUT = 30_000

const execFileAsync = promisify(execFile)

// —— 路径安全检查 ——

/** 沙箱标签，用于越界报错文案。 */
const SANDBOX_LABEL = '沙箱'

async function verifyRealPath(rootDir: string, absolute: string): Promise<void> {
  // 解析符号链接后再校验一次，防止链接把读取带出沙箱。
  const realRoot = await realpath(rootDir)
  const realTarget = await realpath(absolute)
  if (!isInside(realRoot, realTarget)) throw new Error('路径经符号链接解析后超出沙箱范围')
}

// —— FS API ——

/**
 * 构造动态沙箱 fs：rootDir 不再焊死在构造时，而是每次操作时解析当前活跃会话的项目目录。
 *
 * 设计要点：
 *   - getRootDir 每次调用返回最新根（切换项目/会话后即刻生效，无需重启）。
 *   - lastRoot 缓存最近一次解析值，fs.rootDir getter 同步返回它——供 write-file / img-gen
 *     在调用 fs 方法前算绝对路径用；方法执行时会重新解析并刷新缓存，保证实际操作落在最新根。
 *   - initialRoot 是构造时的预解析值，确保首次访问 fs.rootDir（方法尚未执行时）非空。
 */
export function buildFsApi(getRootDir: () => Promise<string>, initialRoot: string): ToolFsApi {
  let lastRoot = resolve(initialRoot)
  const resolveRoot = async (): Promise<string> => {
    lastRoot = resolve(await getRootDir())
    return lastRoot
  }

  return {
    get rootDir(): string {
      return lastRoot
    },

    async readText(relPath) {
      const resolvedRoot = await resolveRoot()
      const absolute = resolveWithin(resolvedRoot, relPath, SANDBOX_LABEL)
      await verifyRealPath(resolvedRoot, absolute)
      const info = await stat(absolute)
      if (info.size > MAX_FILE_BYTES) {
        throw new Error(`文件过大：${info.size} 字节（上限 ${MAX_FILE_BYTES} 字节）`)
      }
      // 不做字符截断：截断属于「给模型看什么」，由各工具按自己的行数/字数预算处理；
      // 能力层截断会悄悄破坏 grep 与 edit 的完整性。
      return readFile(absolute, 'utf-8')
    },

    async readAsBase64(relPath) {
      const resolvedRoot = await resolveRoot()
      const absolute = resolveWithin(resolvedRoot, relPath, SANDBOX_LABEL)
      await verifyRealPath(resolvedRoot, absolute)
      const info = await stat(absolute)
      if (info.size > MAX_FILE_BYTES) {
        throw new Error(`文件过大：${info.size} 字节（上限 ${MAX_FILE_BYTES} 字节）`)
      }
      const buf = await readFile(absolute)
      const mime = guessMime(absolute)
      return { mime, data: buf.toString('base64') }
    },

    async writeText(relPath, content) {
      const resolvedRoot = await resolveRoot()
      const absolute = resolveWithin(resolvedRoot, relPath, SANDBOX_LABEL)
      const parent = resolve(absolute, '..')
      await mkdir(parent, { recursive: true })
      await writeFile(absolute, content, 'utf-8')
    },

    async writeBinary(relPath, base64) {
      const resolvedRoot = await resolveRoot()
      const absolute = resolveWithin(resolvedRoot, relPath, SANDBOX_LABEL)
      const parent = resolve(absolute, '..')
      await mkdir(parent, { recursive: true })
      // base64 入参（不带 data URL 前缀）；非合法 base64 交给 Buffer 抛错，不静默吞掉。
      await writeFile(absolute, Buffer.from(base64, 'base64'))
    },

    async listDir(relPath) {
      const resolvedRoot = await resolveRoot()
      // 空串表示根目录：walkFiles 从 '' 起遍历，必须能列出根，否则整个扫描静默返回空。
      // 不交给 resolveSafe——它对空串抛「路径必须是非空字符串」，那是针对读具体文件的约束。
      const absolute = relPath.trim() === '' ? resolvedRoot : resolveWithin(resolvedRoot, relPath, SANDBOX_LABEL)
      await verifyRealPath(resolvedRoot, absolute)
      const entries = await readdir(absolute, { withFileTypes: true })
      return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() }))
    },

    async stat(relPath) {
      const resolvedRoot = await resolveRoot()
      const absolute = resolveWithin(resolvedRoot, relPath, SANDBOX_LABEL)
      await verifyRealPath(resolvedRoot, absolute)
      const info = await stat(absolute)
      return { size: info.size, isDir: info.isDirectory(), modified: info.mtimeMs }
    },
  }
}

function guessMime(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    pdf: 'application/pdf',
  }
  return map[ext] ?? 'application/octet-stream'
}

// —— Shell API ——

/** execFile 的失败对象：spawn 级失败只有字符串 code，进程级失败才有数字 code。 */
type ExecFailure = NodeJS.ErrnoException & {
  stdout?: Buffer
  stderr?: Buffer
  killed?: boolean
  code?: string | number
}

export function buildShellApi(
  getCwd: () => Promise<string>,
  getScratchDir?: () => Promise<string | null>,
): ToolShellApi {
  return {
    async exec(command, options = {}) {
      // cwd 每次执行时解析：与 fs 沙箱同根，切换项目后即刻落在新目录，无需重启。
      const cwd = await getCwd()
      const timeout = options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT
      // 暂存目录只通过环境变量告知，不改变 shell 的路径权限；解析失败时退回原始环境，
      // 不能因为一个辅助路径让整条命令无法执行。
      const scratchDir = getScratchDir === undefined
        ? null
        : await getScratchDir().catch(() => null)
      const env = scratchDir === null ? process.env : { ...process.env, BLG_SCRATCH_DIR: scratchDir }
      try {
        // shell —— 固定为解析出的 bash / PowerShell（见 shell.ts），不再落到 cmd.exe，
        // 避免 cmd 与 Unix 同名命令的语义歧义。命令整体交给它解释，支持管道、重定向、&& 与带引号参数。
        // cwd —— 与 fs 沙箱同根，模型在 shell 与 fs 工具中看到的是同一个坐标系。
        // encoding: 'buffer' —— 输出编码由 decodeOutput 判断，不预设 UTF-8。
        const { stdout, stderr } = await execFileAsync(command, {
          timeout,
          cwd,
          env,
          encoding: 'buffer',
          maxBuffer: MAX_SHELL_CAPTURE,
          shell: resolveShell().path,
          windowsHide: true,
        })
        return { stdout: truncate(decodeOutput(stdout)), stderr: truncate(decodeOutput(stderr)), exitCode: 0 }
      } catch (error: unknown) {
        const e = error as ExecFailure

        // 输出超过 maxBuffer：命令跑起来了、只是输出过大被终止，已捕获的部分仍有效。
        // 截断回灌并给出收窄建议——若按「命令无法启动」报错，模型会误以为命令本身不可用。
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          const notice =
            `输出超过上限（${MAX_SHELL_CAPTURE / 1024 / 1024}MB）被终止，` +
            `仅保留首尾共 ${MAX_SHELL_OUTPUT / 1024}KB，请缩小输出范围（如限定路径、加 | head）后重试`
          return {
            stdout: truncate(decodeOutput(e.stdout ?? Buffer.alloc(0))),
            stderr: truncate([notice, decodeOutput(e.stderr ?? Buffer.alloc(0))].filter(Boolean).join('\n')),
            exitCode: -1,
          }
        }

        // 其余字符串 code 表示进程根本没起来（命令不存在、无执行权限）：
        // 这不是「命令执行失败」，而是工具能力失败，必须抛错让模型换做法，而非伪装成 exit code。
        if (typeof e.code === 'string') {
          throw new Error(`命令无法启动（${e.code}）：${e.message}`)
        }
        // 非零退出码与超时终止都算「跑完了但有结果」，连同输出一起回灌。
        const stderr = e.killed === true
          ? `命令超时（${timeout}ms）被终止`
          : decodeOutput(e.stderr ?? Buffer.alloc(0)) || e.message
        return {
          stdout: truncate(decodeOutput(e.stdout ?? Buffer.alloc(0))),
          stderr: truncate(stderr),
          exitCode: typeof e.code === 'number' ? e.code : -1,
        }
      }
    },
  }
}

/**
 * 解码命令输出：先按 UTF-8 严格解码，失败则按 GBK 解码。
 *
 * Windows 控制台命令按本地代码页输出（中文系统为 GBK），而跨平台工具（git 等）通常输出 UTF-8；
 * 预设任一种都会让另一类变成乱码。严格 UTF-8 失败即回退，覆盖两种现实。
 */
function decodeOutput(buffer: Buffer): string {
  if (buffer.length === 0) return ''
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer)
    } catch {
      return buffer.toString('utf-8')
    }
  }
}

/**
 * 截断单流输出：保留头部（命令回显、开头结论）与尾部（错误摘要、统计行），中间标注省略量。
 * 只留头部会丢掉命令输出里最关键的结尾——例如查找结果的计数、失败原因往往在最后几行。
 */
function truncate(text: string): string {
  if (text.length <= MAX_SHELL_OUTPUT) return text

  // 按行边界切分，避免把一行劈成两半；单行超长输出（无换行）时退回按字符切。
  const headNewline = text.lastIndexOf('\n', MAX_SHELL_HEAD)
  const tailNewline = text.indexOf('\n', text.length - MAX_SHELL_TAIL)
  const headEnd = headNewline === -1 ? MAX_SHELL_HEAD : headNewline + 1
  const tailStart = tailNewline === -1 ? text.length - MAX_SHELL_TAIL : tailNewline + 1

  const omitted = text.slice(headEnd, tailStart)
  const omittedLines = omitted.split('\n').length - 1
  return `${text.slice(0, headEnd)}…（省略 ${omittedLines} 行 / ${omitted.length} 字符）…\n${text.slice(tailStart)}`
}
