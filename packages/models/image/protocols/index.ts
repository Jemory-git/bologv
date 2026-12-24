/**
 * 协议注册表：ImgProtocol → 适配器 的静态映射。
 * 新增协议 = 加一个适配器文件 + 这里一行；分发器与消费方零改动。
 * Record<ImgProtocol, ...> 保证枚举扩展时编译期强制补齐。
 */

import type { ImgProtocol } from '../../types.ts'
import type { ImageAdapter } from './types.ts'
import { openaiImgSync } from './openai-img-sync.ts'
import { dashscopeImgAsync } from './dashscope-img-async.ts'

export const adapters: Record<ImgProtocol, ImageAdapter> = {
  'openai-img-sync': openaiImgSync,
  'dashscope-img-async': dashscopeImgAsync,
}
