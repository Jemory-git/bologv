/**
 * 图片内嵌：把图片引用读成模型可见的多模态片段。
 *
 * 路径化设计：user 消息只带路径，文档由模型调 read_file 读取（落 tool/result，不可变）。
 * 这里只负责「图片内嵌」一条接缝：仅当主模型支持读图时，把图片引用从快照读成多模态片段。
 * 投影解析不抛错，缺失降级。
 */

import type { ChatContentPart } from '@pkg/models/language/types.ts'
import { referenceWorkPath } from '@pkg/session'
import type { ReferenceMeta } from '@pkg/session'
import type { ImageEmbedParts } from '@pkg/loop'
import { findModelDef } from '../storage/index.ts'
import { MAX_REFERENCE_BYTES, readReferenceBytes } from './files.ts'

/**
 * 图片内嵌解析（不抛错）：仅当主模型支持 image 输入时，把图片引用从快照（referenceWorkPath）
 * 读成多模态片段；文档与非 capable 模型一律不内嵌（走路径 + 工具路线）。
 * 键用 referenceWorkPath 而非原始 path：锚点展示的就是它，内嵌字节必须与锚点同源；
 * 同一原文件改后重新引用会得到不同快照，因此两张图各自独立内嵌，互不覆盖。
 *
 * 内嵌前先过体积闸门：超限图片不内嵌，只留锚点 + understand_image 路线，
 * 避免 base64（再膨胀 1/3）把请求撑爆上游限制。
 */
export async function resolveImageEmbeds(
  references: readonly ReferenceMeta[],
  modelRef: string,
): Promise<ImageEmbedParts> {
  const imageEmbeds = new Map<string, ChatContentPart>()
  if (references.length === 0) return imageEmbeds

  const def = await findModelDef(modelRef).catch(() => null)
  if (def === null || !def.inputModalities.includes('image')) return imageEmbeds

  for (const reference of references) {
    if (reference.kind !== 'image') continue
    // 闸门：超过上限的图片不进请求体。当前阈值复用参考文件上限；
    // 各模型的图片上限尚未进配置，后续由模型侧提供，这里只负责「超限就跳过」。
    if (reference.size > MAX_REFERENCE_BYTES) continue
    const data = await readReferenceBytes(reference)
    if (data !== null) {
      imageEmbeds.set(referenceWorkPath(reference), {
        type: 'image',
        source: 'base64',
        mimeType: reference.mime,
        data: data.toString('base64'),
      })
    }
  }
  return imageEmbeds
}
