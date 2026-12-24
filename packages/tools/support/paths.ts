/**
 * 路径安全：把「相对路径 → 根内绝对路径」的判定收敛到一处。
 *
 * 项目沙箱（fs 工具）与会话暂存目录（scratch）共用同一套越界规则，
 * 只是根不同、报错文案不同。规则若各写一份，迟早分叉出两种安全语义。
 */

import { isAbsolute, relative, resolve, sep } from 'node:path'

/** target 是否位于 root 之内（含 root 自身）。 */
export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * 把相对路径解析成 root 内的绝对路径；越界直接抛错。
 * label 用于报错文案（如「沙箱」「暂存目录」），让模型知道撞的是哪条边界。
 */
export function resolveWithin(root: string, relPath: string, label: string): string {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new Error('路径必须是非空字符串')
  }
  const absolute = resolve(root, relPath)
  if (!isInside(root, absolute)) throw new Error(`路径超出${label}范围：${relPath}`)
  return absolute
}
