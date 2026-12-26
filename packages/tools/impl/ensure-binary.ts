/**
 * ensure_binary —— 外部二进制管理工具。
 *
 * 对模型暴露极简接口：{ name, action, force }。安装逻辑（下载、解压、
 * 版本校验）全部收敛在工具内部 registry，skill / prompt 只负责"知道要用什么"。
 *
 * fixedFavorite: true —— 始终下发，不走 query_capabilities 动态发现。
 * 理由：视频 / PDF / 浏览器等能力是否可用，模型必须在规划阶段就知道，
 * 而不是等它想到要调 ffmpeg 时才发现工具不存在。
 */

import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as https from 'node:https'
import { basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { IncomingMessage } from 'node:http'
import type { ToolExecution, ToolFactory, ToolRunContext } from '../types.ts'

// promisify(execFile) 的返回类型在 NodeNext 下较绕——用显式类型包装一下。
const execFileAsync = promisify(execFile) as (
  file: string,
  args?: readonly string[],
  options?: { timeout?: number } & Record<string, unknown>,
) => Promise<{ stdout: string; stderr: string }>

// —— 注册表：每个二进制的安装方法 ——

interface BinarySpec {
  exe: string
  version: string
  url: string
}

const BINARY_REGISTRY: Record<string, BinarySpec> = {
  ffmpeg: {
    exe: 'ffmpeg',
    version: '7.1.1',
    url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  },
}

const KNOWN_BINARIES = Object.keys(BINARY_REGISTRY)

/**
 * 下载阶段的总预算。socket 空闲超时挡不住「慢速但持续」的水流
 * （10KB/s 能拖几十分钟不触发任何超时），所以限制的是总时长而不是间隔。
 */
const DOWNLOAD_BUDGET_MS = 180_000

// —— 工厂 ——

export const ensureBinary: ToolFactory = (ctx) => ({
  name: 'ensure_binary',
  uiName: '安装外部工具',
  description:
    `检查或安装本应用所需的外部二进制（当前支持：${KNOWN_BINARIES.join('、')}）。首次使用需要它们的能力（如视频生成）前先调用本工具确认依赖可用。已装则直接返回，缺失时自动下载安装到用户数据目录。`,
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: `二进制名称。当前支持：${KNOWN_BINARIES.join('、')}。`,
      },
      action: {
        type: 'string',
        enum: ['check', 'install', 'list'],
        description: 'check = 仅检查可用性；install = 缺失时下载安装；list = 列出所有已知二进制的安装状态。',
      },
      force: {
        type: 'boolean',
        description: 'install 时是否强制重装（忽略已安装）。默认 false。',
      },
    },
    required: ['name', 'action'],
  },
  disableable: false,
  favoriteEditable: false,
  fixedFavorite: true,
  async run(args, execution) {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    const action = args.action as string
    const force = args.force === true

    if (action === 'list') return await actionList(ctx)

    if (!name || !BINARY_REGISTRY[name]) {
      return { ok: false, content: `未知二进制"${name}"。当前支持：${KNOWN_BINARIES.join('、')}。` }
    }

    switch (action) {
      case 'check':   return await actionCheck(ctx, name)
      case 'install': return await actionInstall(ctx, name, force, execution)
      default:        return { ok: false, content: `未知 action "${action}"。` }
    }
  },
})

// —— resolveBinary ——

function resolveBinary(binariesDir: string | undefined, name: string): string | null {
  const spec = BINARY_REGISTRY[name]!
  const isWin = process.platform === 'win32'
  const exeName = isWin ? `${spec.exe}.exe` : spec.exe

  if (binariesDir) {
    const localPath = join(binariesDir, name, exeName)
    if (fs.existsSync(localPath)) return localPath
  }
  return null
}

// —— actions ——

async function actionCheck(ctx: ToolRunContext, name: string) {
  const binariesDir = ctx.systemInfo?.binariesDir
  const path = resolveBinary(binariesDir, name)

  if (path) {
    try {
      const { stdout } = await execFileAsync(path, ['-version'], { timeout: 5000 })
      const firstLine = stdout.split('\n')[0]?.trim() ?? ''
      return { ok: true, content: `已安装（本地）：${firstLine}\n路径：${path}` }
    } catch {
      return { ok: true, content: `本地文件存在但无法执行，建议 force 重装。路径：${path}` }
    }
  }

  // 探测系统 PATH 中的（winget / brew 装的）
  const whichCmd = process.platform === 'win32' ? 'where' : 'which'
  let sysPath = ''
  try {
    const { stdout } = await execFileAsync(whichCmd, [BINARY_REGISTRY[name]!.exe], { timeout: 3000 })
    sysPath = stdout.split('\n')[0]?.trim() ?? ''
  } catch {
    // 不在 PATH
  }

  if (sysPath) {
    try {
      const { stdout } = await execFileAsync(sysPath, ['-version'], { timeout: 5000 })
      const firstLine = stdout.split('\n')[0]?.trim() ?? ''
      return { ok: true, content: `已安装（系统 PATH）：${firstLine}\n路径：${sysPath}` }
    } catch {
      return { ok: true, content: `系统 PATH 中有 ${sysPath} 但无法执行。` }
    }
  }

  return {
    ok: true,
    content: `未安装。调用 ensure_binary({name:"${name}", action:"install"}) 自动下载安装。`,
  }
}

async function actionInstall(ctx: ToolRunContext, name: string, force: boolean, execution: ToolExecution | undefined) {
  const spec = BINARY_REGISTRY[name]!
  const binariesDir = ctx.systemInfo?.binariesDir
  if (!binariesDir) {
    return { ok: false, content: 'binariesDir 未配置（boot 未注入）。这是框架问题。' }
  }

  const localDir = join(binariesDir, name)
  const localExe = join(localDir, process.platform === 'win32' ? `${spec.exe}.exe` : spec.exe)

  if (!force && fs.existsSync(localExe)) {
    return { ok: true, content: `已安装。路径：${localExe}。force=true 可重装。` }
  }

  await fsp.mkdir(localDir, { recursive: true })

  // 用户取消与下载总预算合成一个信号：任一触发都中止下载。
  // 取消要抛给循环（记 run/aborted），超时与网络错误才是工具失败（模型可换路）。
  const deadline = AbortSignal.timeout(DOWNLOAD_BUDGET_MS)
  const signal = execution?.signal === undefined ? deadline : AbortSignal.any([execution.signal, deadline])

  // 暂存策略：zip 与解压目录都是临时产物，成功或失败都要清掉；
  // 解压到独立暂存目录，force 重装失败时不会污染已能用的旧二进制。
  const tmpZip = join(localDir, `_download_${Date.now()}.zip`)
  const staging = join(localDir, `_extract_${Date.now()}`)
  const cleanup = async (): Promise<void> => {
    await fsp.rm(tmpZip, { force: true }).catch(() => undefined)
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }

  // 1. 下载 zip
  const zipName = spec.url.split('/').pop() ?? spec.url
  execution?.report({ activity: 'download', detail: zipName })
  try {
    await downloadZip(spec.url, tmpZip, {
      signal,
      onTick: (received, total) => {
        execution?.report({
          activity: 'download',
          detail: zipName,
          progress: {
            // 响应没有 content-length 时只报已下载量，不编一个百分比。
            ratio: total === undefined || total === 0 ? undefined : received / total,
            text: total === undefined ? formatBytes(received) : `${formatBytes(received)} / ${formatBytes(total)}`,
          },
        })
      },
    })
  } catch (err: unknown) {
    await cleanup()
    execution?.signal?.throwIfAborted()
    const reason = deadline.aborted
      ? `超过 ${DOWNLOAD_BUDGET_MS / 1000}s 仍未下完`
      : err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      content: `下载失败：${reason}。可能是网络不通；可手动下载 ${spec.url} 解压到 ${localDir}。`,
    }
  }

  // 2. 解压到暂存目录
  execution?.signal?.throwIfAborted()
  execution?.report({ activity: 'unzip', detail: zipName })
  try {
    await unzip(tmpZip, staging, (done, total) => {
      execution?.report({
        activity: 'unzip',
        detail: zipName,
        progress: {
          ratio: total === 0 ? undefined : done / total,
          text: `${done} / ${total} 项`,
        },
      })
    })
  } catch (err: unknown) {
    await cleanup()
    execution?.signal?.throwIfAborted()
    return { ok: false, content: `解压失败：${String(err)}。临时文件已清理，可重试。` }
  }

  // 3. 定位二进制并提到安装根：版本目录名随上游版本变化，不能写死。
  execution?.signal?.throwIfAborted()
  const exeName = process.platform === 'win32' ? `${spec.exe}.exe` : spec.exe
  const srcExe = await findExtractedExe(staging, exeName)
  if (srcExe === undefined) {
    await cleanup()
    return { ok: false, content: `解压完成但找不到 ${exeName}，发行包结构可能已变化。` }
  }
  await fsp.copyFile(srcExe, localExe)

  // 4. 清理临时产物
  await cleanup()

  // 5. 验证
  execution?.report({ activity: 'exec', detail: `${spec.exe} -version` })
  try {
    const { stdout } = await execFileAsync(localExe, ['-version'], { timeout: 5000 })
    const firstLine = stdout.split('\n')[0]?.trim() ?? ''
    return { ok: true, content: `安装成功：${firstLine}\n路径：${localExe}` }
  } catch (err: unknown) {
    return { ok: false, content: `安装完成但执行校验失败：${String(err)}。可手动运行 ${localExe} 确认。` }
  }
}

async function actionList(ctx: ToolRunContext) {
  const binariesDir = ctx.systemInfo?.binariesDir
  const results = KNOWN_BINARIES.map((n) => {
    const path = resolveBinary(binariesDir, n)
    return path ? `  ${n} ✓ 已安装（${path}）` : `  ${n} ✗ 未安装`
  })
  return { ok: true, content: `已知二进制安装状态：\n${results.join('\n')}` }
}

// —— 工具函数 ——

interface DownloadOptions {
  /** 总预算与用户取消的合成信号；中止时 pipeline 同时销毁读写两端。 */
  signal: AbortSignal
  onTick?: (received: number, total?: number) => void
}

/** https → 文件下载；总时长由 signal 决定，不再依赖 socket 空闲超时。 */
async function downloadZip(url: string, dest: string, options: DownloadOptions): Promise<void> {
  const res = await openResponse(url, options.signal)
  const total = Number(res.headers['content-length']) || undefined
  let received = 0
  res.on('data', (chunk: Buffer) => {
    received += chunk.length
    options.onTick?.(received, total)
  })
  // pipeline 在失败/中止时销毁两端并汇总错误；手写 pipe 会漏 res 的 error 且不关闭写流。
  await pipeline(res, fs.createWriteStream(dest), { signal: options.signal })
  options.onTick?.(received, total)
}

/** 跟随 3xx 拿到 200 响应；非 200 视为失败。 */
function openResponse(url: string, signal: AbortSignal, redirects = 0): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { signal }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && res.headers.location !== undefined) {
        res.resume() // 释放当前响应，避免悬挂的 socket
        if (redirects >= 5) {
          reject(new Error('重定向次数过多'))
          return
        }
        resolve(openResponse(res.headers.location, signal, redirects + 1))
        return
      }
      if (status !== 200) {
        res.resume()
        reject(new Error(`HTTP ${status}`))
        return
      }
      resolve(res)
    })
    req.on('error', reject)
  })
}

/**
 * 在解压目录里定位二进制：发行包的版本目录名随上游版本变化（7.1.1 → 9.1），不能写死。
 * 优先取 bin/ 下的匹配，其次任意深度的同名文件。
 */
async function findExtractedExe(root: string, exeName: string): Promise<string | undefined> {
  let fallback: string | undefined

  const walk = async (dir: string, depth: number): Promise<string | undefined> => {
    if (depth > 6) return undefined
    const items = await fsp.readdir(dir, { withFileTypes: true })
    for (const item of items) {
      const full = join(dir, item.name)
      if (item.isDirectory()) {
        const found = await walk(full, depth + 1)
        if (found !== undefined) return found
      } else if (item.name === exeName) {
        if (basename(dir) === 'bin') return full
        fallback ??= full
      }
    }
    return undefined
  }

  const preferred = await walk(root, 0)
  return preferred ?? fallback
}

/** 解压 zip 到 targetDir（yauzl）；onProgress 收到已处理条目数与总条目数。 */
async function unzip(zipPath: string, targetDir: string, onProgress?: (done: number, total: number) => void): Promise<void> {
  // yauzl 无官方 @types，dynamic import + 全 any。
  const mod: any = await import('yauzl')
  return new Promise((resolve, reject) => {
    mod.open(zipPath, { lazyEntries: true }, (err: Error | null, zip: any) => {
      if (err) { reject(err); return }
      const total: number = zip.entryCount ?? 0
      let done = 0
      // 每处理完一个条目才推进：目录在建完后、文件在写盘关闭后，失败时不虚报进度。
      const advance = (): void => {
        done += 1
        onProgress?.(done, total)
        zip.readEntry()
      }
      zip.readEntry()
      zip.on('entry', (entry: any) => {
        const fullPath = join(targetDir, entry.fileName)
        if (entry.fileName.endsWith('/')) {
          fsp.mkdir(fullPath, { recursive: true }).then(advance).catch(reject)
        } else {
          fsp.mkdir(join(fullPath, '..'), { recursive: true }).then(() => {
            zip.openReadStream(entry, (e: Error | null, readStream: any) => {
              if (e) { reject(e); return }
              const out = fs.createWriteStream(fullPath)
              readStream.pipe(out)
              out.on('finish', () => { out.close(); advance() })
              out.on('error', reject)
            })
          }).catch(reject)
        }
      })
      zip.on('end', resolve)
      zip.on('error', reject)
    })
  })
}

/** 字节量化文本：进度由工具按自己的量纲算好，UI 不再解析单位。 */
function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  // 字节量级保留整数，其余保留一位小数；避免「22.0 KB」这类噪音。
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${value.toFixed(digits)} ${units[unit]}`
}
