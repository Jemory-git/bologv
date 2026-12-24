/**
 * 待应用区：<workingDir>/.bologv/staging，用于「整文件重写已存在文件」的场景。
 *
 * 本模块不做任何隐式重定向：读写始终作用于调用方给定的路径。它只提供四件事：
 *   1. 约定路径的拼装与判定（stagingPath / isStagingPath）；
 *   2. 覆盖前检查（writeRefusal，按 'text' / 'artifact' 区分）——写保护分两种：
 *      文本允许改写待应用副本（差异可读、可反复迭代），二进制产物任何位置都不覆盖；
 *   3. 暂存区自身的准备（prepareStaging）：建目录并落下忽略规则；
 *   4. 副本查询（stagedCopyExists / stagedMissingHint）——读取或输入缺失时如实告知另有一份，而不是替换内容。
 *
 * 为什么不做重定向：读取被换源会让模型拿到另一份文件的内容且难以察觉；
 * 写入被换源会让工具名和参数承诺的语义失效。改成「拒绝 + 说明落点」后，
 * 下一步由模型自己决定，失败是可见的而非静默的。
 *
 * 暂存区根自带 .gitignore（内容 `*`），不改用户的 .gitignore；
 * 点目录不会被 find_files / grep_files 遍历（见 walk.ts），但在 tsconfig include 为 `**`
 * 这类配置下仍可能被构建工具扫到，这是项目内落点的已知代价。
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isInside } from './paths.ts'
import type { ToolFsApi } from '../types.ts'

/** 待应用区相对工作目录的位置。 */
const STAGING_DIR = join('.bologv', 'staging')

/** 待应用区根的绝对路径。 */
export function stagingRoot(workingDir: string): string {
  return resolve(workingDir, STAGING_DIR)
}

/** 某工作目录相对路径在待应用区里的对应位置。 */
export function stagingPath(relPath: string): string {
  return join(STAGING_DIR, relPath)
}

/** 该路径是否落在待应用区内（暂存区允许覆盖，不做存在性拦截）。 */
export function isStagingPath(fs: ToolFsApi, relPath: string): boolean {
  return isInside(stagingRoot(fs.rootDir), resolve(fs.rootDir, relPath))
}

/** 已确保存在的待应用区根，避免每次写入都重复创建目录与忽略文件。 */
const ensured = new Set<string>()

async function statOf(fs: ToolFsApi, relPath: string): Promise<{ isDir: boolean } | undefined> {
  return fs.stat(relPath).catch(() => undefined)
}

/** 写入暂存区前调用：建目录并写下忽略规则。非暂存区路径无需准备。 */
export async function prepareStaging(fs: ToolFsApi, relPath: string): Promise<void> {
  if (!isStagingPath(fs, relPath)) return
  const root = stagingRoot(fs.rootDir)
  if (ensured.has(root)) return
  await mkdir(root, { recursive: true })
  await writeFile(join(root, '.gitignore'), '*\n', 'utf8')
  ensured.add(root)
}

/** 该路径在待应用区是否另有副本（用于读取时如实提示，不替换内容）。 */
export async function stagedCopyExists(fs: ToolFsApi, relPath: string): Promise<boolean> {
  if (isStagingPath(fs, relPath)) return false
  return (await statOf(fs, stagingPath(relPath))) !== undefined
}

/**
 * 工作目录里找不到某路径、但待应用区有同名副本时的提示行：只说明原因与位置，
 * 不改写调用方传入的路径——下一步由模型自己决定是否改传待应用区路径。
 */
export async function stagedMissingHint(fs: ToolFsApi, relPath: string): Promise<string> {
  if ((await statOf(fs, relPath)) !== undefined) return ''
  if (!(await stagedCopyExists(fs, relPath))) return ''
  return `\n提示：工作目录中没有 "${relPath}"，待应用区有同名文件 ${stagingPath(relPath)}，如需使用请改传该路径。`
}

/** 写入类别：文本允许改写待应用区副本，产物在任何位置都不覆盖。 */
export type WriteKind = 'text' | 'artifact'

/**
 * 写入前检查：返回拒绝文案，可写则返回 undefined。
 * 目标为目录时单独报目录错误，不给出待应用区落点。
 * 文本有可比对的差异，反复改写同一份待应用副本是正常迭代；产物是二进制，
 * 覆盖等于让上一版在用户应用前彻底消失，所以任何位置已存在都拒绝，迭代只能另存新文件。
 */
export async function writeRefusal(fs: ToolFsApi, relPath: string, kind: WriteKind): Promise<string | undefined> {
  const info = await statOf(fs, relPath)
  if (info === undefined) return undefined
  if (info.isDir) return `拒绝写入 ${relPath}：该路径已存在且是目录，未做任何修改。请指定具体文件名。`
  if (kind === 'text') {
    if (isStagingPath(fs, relPath)) return undefined
    return `拒绝覆盖 ${relPath}：文件已存在，未做任何修改。整体重写请写到 ${stagingPath(relPath)}（工作目录原文件保持不变）；只改局部内容请用 edit_file。`
  }
  if (isStagingPath(fs, relPath)) {
    return `拒绝覆盖 ${relPath}：待应用区已有同名产物，未做任何修改。请换一个文件名保存这一版（如带版本号或时间戳）。`
  }
  return `拒绝覆盖 ${relPath}：文件已存在，未做任何修改。要保留原文件请写到 ${stagingPath(relPath)}；要另存一版请换文件名。`
}
