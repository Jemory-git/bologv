/**
 * generate_image —— 图片生成工具：根据文字描述与可选参考图生成图片并持久化到工作目录。
 *
 * 调 ctx.lim（图片模型服务）出图：默认模型与默认尺寸/水印由「模型偏好」的图片类别决定，
 * 工具显式传入的 size / watermark 覆盖类别默认值（不传则沿用默认）。
 * 参考图优先直传历史 HTTP URL；没有 URL 时才读取本地文件并转为 base64，避免浪费有效临时链接。
 * 同时给了 url 与 path 时先做 URL 可达性预检（Range GET 只取首字节）：不可达就提前改用本地字节，
 * 省掉一次注定失败的生图调用。预检只覆盖「本机能否访问」，不代表上游能拉到（防盗链、出口受限等），
 * 这类差异不做自动重试，失败时提示模型改成只传 path——多一轮对话，而不是一次隐藏的重复请求。
 * 只给 url 时不预检——本机网络能连通不代表上游能拉到，预检结论没有可执行的动作。
 * 生成结果（上游可能给临时 URL，也可能给 base64）统一落盘到工作目录的 generated/ 子目录，
 * 产出物同时保留 URL 与绝对路径：前者供后续生成直接引用，后者提供不受临时 URL 有效期影响的持久副本。
 * 落盘结果同时按 ARTIFACTS_DATA_KEY 上报，UI 据此把生成图作为「本轮产出」展示。
 */

import { resolve } from 'node:path'
import { errorMessage } from '@pkg/errors'
import { fetchWithError } from '@pkg/http'
import { ARTIFACTS_DATA_KEY } from '../types.ts'
import type { GeneratedImage, ImageGenResult, ImageInput } from '@pkg/models/image/types.ts'
import type { ReferenceReaderApi, ToolArtifact, ToolFactory, ToolFsApi, ToolResult } from '../types.ts'

/** 生成图在工作目录下的存放子目录。 */
const GENERATED_DIR = 'generated'

/** 参考图 URL 预检超时：只验证可达性，不下载完整图片。 */
const PROBE_TIMEOUT_MS = 5_000

/** 落盘扩展名 → MIME：上游没给 mime 时按扩展名补齐，避免产出物缺类型信息。 */
const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

export const generateImage: ToolFactory = (ctx) => ({
  name: 'generate_image',
  uiName: '生成图片',
  description:
    '根据文字描述生成或修改图片。生成的图片会保存到工作目录的 generated/ 子目录，并同时返回临时 URL 与本地绝对路径。可选 images 传入参考图（优先使用历史结果的 URL，同时给 path 时 url 不可达会自动改用本地文件）、width/height 指定尺寸（须同时给出）、watermark 指定是否加水印。',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: '图片描述（中文或英文），越具体出图越准' },
      images: {
        type: 'array',
        description:
          '可选。参考图列表。每项可同时传 url 与 path：url 存在时直接透传；仅有 path 时读取为 base64。建议 url 与 path 一起给：会先预检 url 是否可达，不可达时自动改用本地文件；预检通过但上游仍拉不到时，可改为只传 path 重试。',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '参考图的 HTTP/HTTPS 地址，优先使用' },
            path: { type: 'string', description: '参考图的本地绝对路径；无可用 URL 时使用' },
          },
          additionalProperties: false,
        },
      },
      width: { type: 'integer', minimum: 1, description: '可选。输出宽度（像素），须与 height 同时给出' },
      height: { type: 'integer', minimum: 1, description: '可选。输出高度（像素），须与 width 同时给出' },
      watermark: { type: 'boolean', description: '可选。是否添加水印；不传用默认设置' },
    },
    required: ['prompt'],
  },
  // 常驻：图像生成本身就是任务的第一步，模型不该为一件事先走一遍 query_capabilities。
  // 与 create-skill 同一档位：favorite 固定，但仍允许用户禁用。
  favoriteEditable: false,
  fixedFavorite: true,
  async run(args, execution): Promise<ToolResult> {
    if (!ctx.lim) {
      return { ok: false, content: '图片生成服务未启用：请在「配置模型」中添加图片模型后重试。' }
    }

    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
    if (prompt === '') return { ok: false, content: 'prompt 不能为空' }

    const size = parseSize(args.width, args.height)
    const watermark = typeof args.watermark === 'boolean' ? args.watermark : undefined

    const lim = ctx.lim
    const request = (images: ImageInput[]): Promise<ImageGenResult> =>
      lim.generate({ prompt, size, watermark, logs: ctx.logs, ...(images.length > 0 ? { images } : {}) })

    let result: ImageGenResult
    /** 成功结果前的提示：说明本次发生了 URL→本地切换，避免模型下一轮继续拿失效链接重试。 */
    const notes: string[] = []
    let inputs: ImageInput[]
    try {
      const resolved = await resolveImageInputs(args.images, ctx.referenceReader, execution?.signal)
      inputs = resolved.inputs
      for (const index of resolved.switchedToLocal) {
        notes.push(`第 ${index + 1} 张参考图的 URL 无法访问，已改用本地文件；后续可直接只传 path。`)
      }
    } catch (error) {
      return { ok: false, content: errorMessage(error) }
    }

    try {
      result = await request(inputs)
    } catch (error) {
      // 不自动重试：预检只证明本机能访问，上游可能因防盗链/出口限制仍拉不到。
      // 把「是否改用 path」交回模型，避免用一次隐藏的重复请求掩盖真实的失败原因。
      const hint = inputs.some((input) => input.kind === 'url')
        ? '\n若失败与参考图 URL 有关，可改为只传 path 重试。'
        : ''
      return { ok: false, content: `${errorMessage(error)}${hint}` }
    }

    const images = result.images ?? []
    if (images.length === 0) return { ok: false, content: '图片生成成功但未返回任何图片' }

    const artifacts = await persistImages(ctx.fs, images)
    if (artifacts.length === 0) {
      // 落盘失败（无 fs 或全部下载/解码失败）：退化为回传原始 URL，至少让结果可见。
      return { ok: false, content: formatUrlFallback(images) }
    }

    // 逐张下载/保存是独立失败点，成功数少于请求数时必须告知，否则「已生成 3 张」会被读成全部成功。
    const failed = images.length - artifacts.length
    const summary = failed === 0
      ? `已生成 ${artifacts.length} 张图片，保存到工作目录：`
      : `已生成 ${images.length} 张图片，其中 ${artifacts.length} 张保存到工作目录，另有 ${failed} 张下载或保存失败、未能落盘：`
    const lines = artifacts.map(formatArtifactLocation)
    return {
      ok: true,
      content: `${notes.map((note) => `${note}\n`).join('')}${summary}\n${lines.join('\n')}\n后续基于这些图片生成时，将对应 url 与 path 放入 images；url 有效时不会读取本地文件。`,
      data: { [ARTIFACTS_DATA_KEY]: artifacts },
    }
  },
})

// —— 参数解析 ——

/** width/height 同时为正整数才构成有效尺寸；单边给出则忽略，交类别默认值处理。 */
function parseSize(width: unknown, height: unknown): { width: number; height: number } | undefined {
  if (typeof width !== 'number' || typeof height !== 'number') return undefined
  if (!Number.isInteger(width) || !Number.isInteger(height)) return undefined
  if (width <= 0 || height <= 0) return undefined
  return { width, height }
}

/** 单个参考图的原始来源：预检通过才用 url，否则落到 path。 */
interface ImageSource {
  url: string
  path: string
}

/** 参考图解析结果：可直接发送的入参 + 预检切换记录。 */
interface ResolvedImageInputs {
  inputs: ImageInput[]
  /** 预检发现 URL 不可达、已提前换成本地字节的图片序号（提示文案用 index + 1）。 */
  switchedToLocal: readonly number[]
}

/**
 * 把工具入参解析成图片域契约：URL 直传，本地路径才读 base64。
 * 只有「同时给了 url 与 path」的图才做可达性预检——只有这时预检结论能转成动作（改用本地字节），
 * 省掉一次注定失败的生图；只给 url 时本机能否连通不代表上游能否拉到，预检没有可执行的下文。
 * 预检不是上游视角的保证：通过预检的 URL 仍可能被上游拒绝（防盗链等），那种情况由调用方回给模型处理。
 * 所有参考图先解析成功再发起生图，避免付费请求携带不完整的参考输入。
 */
async function resolveImageInputs(
  value: unknown,
  reader: ReferenceReaderApi | undefined,
  signal: AbortSignal | undefined,
): Promise<ResolvedImageInputs> {
  const sources = parseImageSources(value)
  // 预检并行：多张图不叠加超时；无本地兜底的 URL 直接视为可达（跳过探测）。
  const failure = await Promise.all(
    sources.map((source) => source.url !== '' && source.path !== ''
      ? probeImageUrl(source.url, signal)
      : Promise.resolve(null)),
  )

  const inputs: ImageInput[] = []
  const switchedToLocal: number[] = []
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i]!
    if (source.url === '') {
      inputs.push(await readLocalImage(source.path, reader, i))
      continue
    }
    const reason = failure[i] ?? null
    if (reason === null) {
      inputs.push({ kind: 'url', url: source.url })
      continue
    }
    try {
      inputs.push(await readLocalImage(source.path, reader, i))
    } catch (error) {
      // 两条来源都不可用：把预检结论一并给出，避免只剩「本地读不到」这种半截线索。
      throw new Error(`${errorMessage(error)}（该图 URL 预检也未通过：${reason}）`)
    }
    switchedToLocal.push(i)
  }
  return { inputs, switchedToLocal }
}

/** 入参结构校验与规整；通过后每一项至少有一个来源，url 必须是 http(s)。 */
function parseImageSources(value: unknown): ImageSource[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('images 必须是参考图数组')

  return value.map((raw, i) => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`第 ${i + 1} 张参考图必须是 { url?, path? } 对象`)
    }
    const record = raw as Record<string, unknown>
    if (record.url !== undefined && typeof record.url !== 'string') {
      throw new Error(`第 ${i + 1} 张参考图的 url 必须是字符串`)
    }
    if (record.path !== undefined && typeof record.path !== 'string') {
      throw new Error(`第 ${i + 1} 张参考图的 path 必须是字符串`)
    }

    const url = typeof record.url === 'string' ? record.url.trim() : ''
    const path = typeof record.path === 'string' ? record.path.trim() : ''
    if (url === '' && path === '') throw new Error(`第 ${i + 1} 张参考图必须提供 url 或 path`)
    if (url !== '') assertHttpUrl(url, i)
    return { url, path }
  })
}

/**
 * 预检 URL 可达性：Range GET 只取首字节，2xx 即视为可达；返回失败原因，可达返回 null。
 * 不读正文——Range 被忽略时也不会把整张图读进内存。
 */
async function probeImageUrl(url: string, signal: AbortSignal | undefined): Promise<string | null> {
  try {
    const response = await fetchWithError(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      timeoutMs: PROBE_TIMEOUT_MS,
      ...(signal === undefined ? {} : { signal }),
    })
    await response.body?.cancel()
    return null
  } catch (error) {
    return errorMessage(error)
  }
}

/** 读本地图片并转成 base64 入参；错误文案带序号，方便模型定位是哪一张。 */
async function readLocalImage(
  path: string,
  reader: ReferenceReaderApi | undefined,
  index: number,
): Promise<ImageInput> {
  if (reader === undefined) throw new Error('使用本地参考图需要配置参考文件读取能力')

  let image: { mime: string; data: string } | null
  try {
    image = await reader.readImage2B64(path)
  } catch (error) {
    throw new Error(`读取第 ${index + 1} 张本地参考图失败：${errorMessage(error)}`)
  }
  if (image === null) throw new Error(`第 ${index + 1} 张本地参考图不可读取：${path}`)
  return { kind: 'base64', mimeType: image.mime, data: image.data }
}

function assertHttpUrl(value: string, index: number): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`第 ${index + 1} 张参考图的 url 不是有效地址`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`第 ${index + 1} 张参考图的 url 仅支持 HTTP/HTTPS`)
  }
}

/** 模型可见结果同时保留两个来源，后续轮次无需读取 UI 的结构化 data 即可复用。 */
function formatArtifactLocation(artifact: ToolArtifact, index: number): string {
  const lines = [`${index + 1}. path: ${artifact.path}`]
  if (artifact.url !== undefined) lines.push(`   url: ${artifact.url}`)
  return lines.join('\n')
}

// —— 落盘 ——

/** 把每张图统一转成 base64 后写入沙箱，并整理成产出物；单张失败不阻断其余。 */
async function persistImages(fs: ToolFsApi | undefined, images: GeneratedImage[]): Promise<ToolArtifact[]> {
  if (fs === undefined) return []
  const stamp = timestamp()
  const artifacts: ToolArtifact[] = []
  for (let i = 0; i < images.length; i++) {
    const image = images[i]!
    const base64 = await toBase64(image)
    if (base64 === null) continue
    const ext = extFor(image)
    const name = `gen-${stamp}-${i + 1}.${ext}`
    const relPath = `${GENERATED_DIR}/${name}`
    // 文件名带时间戳，不会与已有文件重名，因此不参与覆盖前检查。
    try {
      await fs.writeBinary(relPath, base64)
    } catch {
      continue
    }
    const artifact: ToolArtifact = {
      path: resolve(fs.rootDir, relPath),
      kind: 'image',
      name,
      mime: image.mimeType ?? MIME_BY_EXT[ext] ?? 'application/octet-stream',
      size: base64Bytes(base64),
    }
    if (image.url !== undefined) artifact.url = image.url
    if (image.width !== undefined) artifact.width = image.width
    if (image.height !== undefined) artifact.height = image.height
    artifacts.push(artifact)
  }
  return artifacts
}

/** base64 解码后的字节数；只做长度换算，不再额外复制整段字节。 */
function base64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

/** 优先用上游给的 base64；否则下载 URL 转 base64。两者皆无返回 null。 */
async function toBase64(image: GeneratedImage): Promise<string | null> {
  if (typeof image.data === 'string' && image.data !== '') return image.data
  if (typeof image.url === 'string' && image.url !== '') {
    try {
      const res = await fetch(image.url)
      if (!res.ok) return null
      const buffer = Buffer.from(await res.arrayBuffer())
      return buffer.toString('base64')
    } catch {
      return null
    }
  }
  return null
}

/** 从 mime 推断扩展名，URL 兜底，最后默认 png。 */
function extFor(image: GeneratedImage): string {
  if (image.mimeType === 'image/jpeg') return 'jpg'
  if (image.mimeType === 'image/png') return 'png'
  if (image.mimeType === 'image/webp') return 'webp'
  if (image.mimeType === 'image/gif') return 'gif'
  if (typeof image.url === 'string') {
    const match = /\.([a-z0-9]{2,4})(?:\?|$)/i.exec(image.url)
    if (match !== null) return match[1]!.toLowerCase()
  }
  return 'png'
}

function formatUrlFallback(images: GeneratedImage[]): string {
  const lines = images.map((image, i) => `${i + 1}. ${image.url ?? '(无可用 URL)'}`)
  return `图片已生成，但无法保存到工作目录：\n${lines.join('\n')}`
}

function timestamp(): string {
  const d = new Date()
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  // 带毫秒：同一秒内两次调用不会撞名（撞名会直接覆盖前一张图）。
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes(),
  )}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`
}
