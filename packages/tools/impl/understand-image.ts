/**
 * understand_image —— 理解图片内容（只读，不修改、不生成图片）。
 *
 * 两种图片来源，由工具按手上信息自己选，模型只需如实给出：
 *   - url：交给视觉模型自己拉取，省一次本地读取与 base64 上传；
 *   - path：本地绝对路径，读字节后内联。
 * path 始终必填，因为它是可靠来源——生成类产出的临时链接一般一天失效，
 * url 拉取失败时自动回退到 path，不让一次过期变成一次失败。
 *
 * 经 ctx.referenceReader 校验路径（任意绝对路径），调「能读图的对话模型」返回文字描述。
 * 模型需求是 language + image 输入：image 类别是图像生成模型，不能用来理解图片。
 * 供无读图能力的主模型使用；结果作为 tool/result 记录，不可变。
 * 历史压缩后可传快照路径（snapshotPath）取回原图再理解。
 */

import { errorMessage } from '@pkg/errors'
import type { ChatImagePart, LLMResult } from '@pkg/models/language/types.ts'
import type { ToolFactory } from '../types.ts'

export const understandImage: ToolFactory = (ctx) => ({
  name: 'understand_image',
  uiName: '理解图片',
  description:
    '理解指定图片并返回文字描述。path 为必填的本地绝对路径；url 可选，通常取自工具产出物：有 url 时优先交给视觉模型直接拉取，url 失效时自动改用 path。仅能「看懂」图片，不能修改、编辑或生成图片。可选 question 指定想了解的问题。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '图片绝对路径；也是 url 失效时的兜底来源' },
      url: { type: 'string', description: '可选。图片的 http/https 链接，通常来自工具产出物；有则优先使用' },
      question: { type: 'string', description: '可选。想了解的关于图片的问题；留空则整体描述' },
    },
    required: ['path'],
  },
  // 框架级：与 read_file 对称——引用文件中的图片随时可能被问及，确保模型随时能看，
  // 否则每条带图消息都要先花一轮 query_capabilities 激活。
  disableable: false,
  favoriteEditable: false,
  fixedFavorite: true,
  async run(args) {
    if (!ctx.referenceReader) return { ok: false, content: 'Tool 未配置参考文件读取能力' }

    const path = String(args.path ?? '').trim()
    if (!path) return { ok: false, content: 'path 不能为空' }

    const url = typeof args.url === 'string' ? args.url.trim() : ''
    if (url !== '' && !/^https?:\/\//i.test(url)) return { ok: false, content: 'url 必须是 http 或 https 链接' }

    const question =
      typeof args.question === 'string' && args.question.trim() !== ''
        ? args.question.trim()
        : '请描述这张图片的内容。'

    // 先校验路径（只读元信息、不读字节）：path 是兜底来源，任何时候都必须可用。
    try {
      await ctx.referenceReader.inspect(path)
    } catch (error) {
      return { ok: false, content: errorMessage(error) }
    }

    const modelRef = await ctx.pickModel({ category: 'language', inputModality: 'image' })
    if (modelRef === undefined) {
      return { ok: false, content: '当前已配置的模型中没有能读图的对话模型（需类别 language 且输入模态含 image），无法理解图片。请前往【设置->配置模型】添加此类模型。' }
    }

    const ask = (image: ChatImagePart): Promise<LLMResult> =>
      ctx.llm.chat({
        messages: [{ role: 'user', content: [image, { type: 'text', text: question }] }],
        tools: [],
        modelRef,
        logs: ctx.logs,
      })

    // 有链接就先用链接：省一次本地读取与 base64 上传。
    if (url !== '') {
      try {
        return { ok: true, content: textOf(await ask({ type: 'image', source: 'url', url })) }
      } catch {
        // 临时链接过期（生成类产物一般一天）不该让整次理解失败：落到下面读本地字节。
      }
    }

    let image: { mime: string; data: string } | null
    try {
      image = await ctx.referenceReader.readImage2B64(path)
    } catch (error) {
      return { ok: false, content: errorMessage(error) }
    }
    if (image === null) return { ok: false, content: `图片不可读取：${path}` }

    return { ok: true, content: textOf(await ask({ type: 'image', source: 'base64', mimeType: image.mime, data: image.data })) }
  },
})

/** 请求未带工具，正常只会返回文本；仍兜底成一句提示，避免把空结果丢给模型。 */
function textOf(result: LLMResult): string {
  return result.kind === 'text' ? result.text : '视觉模型未返回文字描述'
}
