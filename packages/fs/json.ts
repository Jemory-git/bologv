/**
 * JSON 文件原语：原子写 + 损坏隔离读取。
 *
 * 放在无依赖最底层包：service/storage 的配置文件与 packages/projects 的项目清单共用，
 * 避免各自实现一份「临时文件 + rename」与损坏隔离。路径由调用方给出，本模块不关心目录布局。
 *
 * 崩溃安全：写入走「临时文件 + rename」原子替换，读者永远看不到半截内容；
 * 读取遇到损坏（解析失败或形状不符）时隔离原件并回退默认值，不阻塞启动。
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface ReadJsonOptions<T> {
  /** 形状校验；抛错即视为损坏。 */
  parse?: (raw: unknown) => T
  /**
   * 文件缺失或损坏时是否立即用默认值重建文件。默认 true（配置文件要求落盘即存在）；
   * 项目清单这类「首次变更才写」的数据传 false。
   */
  createIfMissing?: boolean
}

/** 临时文件后缀序号：pid + 自增序号，并发写同一文件时互不覆盖临时文件。 */
let tmpSeq = 0

/**
 * 读取 JSON；文件缺失或损坏时回退默认值。
 * parse 可选做形状校验（抛错即视为不可信），与解析失败同等处理。
 */
export async function readJsonFile<T>(path: string, fallback: T, options: ReadJsonOptions<T> = {}): Promise<T> {
  const { parse, createIfMissing = true } = options

  let text: string
  try {
    text = await readFile(path, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
    if (createIfMissing) await writeJsonFile(path, fallback)
    return fallback
  }

  try {
    const raw: unknown = JSON.parse(text)
    return parse ? parse(raw) : (raw as T)
  } catch {
    // 写一半崩溃或手工改坏：隔离原件留待人工恢复，用默认值重建。
    await rename(path, `${path}.corrupt-${Date.now()}`).catch(() => undefined)
    if (createIfMissing) await writeJsonFile(path, fallback)
    return fallback
  }
}

/** 原子写：先写同目录临时文件，再 rename 替换。 */
export async function writeJsonFile<T>(path: string, data: T): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}
