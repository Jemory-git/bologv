/**
 * 存储 Provider 之一：追加式 JSONL 文件。
 *
 * 三个工程要点：
 * 1. 格式版本写进文件名，避免未来不兼容。
 * 2. 追加写只可能损坏最后一行，读取时丢弃尾部不完整记录即可。
 * 3. 同一会话只允许一个写者：锁内记录 PID，持有者已被强杀时可以安全接管。
 */

import { appendFile, link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage } from '@pkg/errors'
import { SessionLockedError, StorageError } from '../errors.ts'
import type { SessionEvent, SessionStore } from '../types.ts'

const LOG_VERSION = 1

/** 日志文件名；格式版本写进文件名，避免未来不兼容。 */
export const LOG_FILE_NAME = `v${LOG_VERSION}.jsonl`

/**
 * 解析 JSONL 文本为事件数组。
 * 崩溃时最后一行可能只写了一半，尾部残缺即丢弃。
 */
export function parseLog(text: string): SessionEvent[] {
  const events: SessionEvent[] = []
  for (const line of text.split('\n')) {
    if (line === '') continue
    try {
      events.push(JSON.parse(line) as SessionEvent)
    } catch {
      // 无法解析的行只可能来自中断写入，跳过即可。
      console.warn(`[session] 丢弃损坏的日志行: ${line.slice(0, 80)}`)
    }
  }
  return events
}

export interface JsonlStoreOptions {
  /** 会话根目录；每个会话一个子目录。 */
  root: string
  /** 会话标识，决定读写哪个日志文件。 */
  id: string
}

export function jsonlStore(options: JsonlStoreOptions): SessionStore {
  const dir = join(options.root, options.id)
  const logPath = join(dir, LOG_FILE_NAME)
  const lockPath = join(dir, 'writer.lock')
  let locked = false

  return {
    async load() {
      await mkdir(dir, { recursive: true })
      await acquireLock()
      let text: string
      try {
        text = await readFile(logPath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw storageErrorOf(error)
      }
      return parseLog(text)
    },

    async append(batch) {
      if (batch.length === 0) return
      const lines = batch.map((event) => JSON.stringify(event)).join('\n')
      try {
        await appendFile(logPath, `${lines}\n`, 'utf8')
      } catch (error) {
        throw storageErrorOf(error, '会话保存失败')
      }
    },

    async close() {
      if (!locked) return
      locked = false
      try {
        await rm(lockPath, { force: true })
      } catch (error) {
        throw storageErrorOf(error, '释放会话锁失败')
      }
    },
  }

  // ---------------------------------------------------------------------------

  async function acquireLock(): Promise<void> {
    if (locked) return
    try {
      await writeLockFile()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw storageErrorOf(error, '获取会话锁失败')
      if (!(await isLockStale())) {
        throw new SessionLockedError(options.id, lockPath)
      }
      // 持有者已被强杀时会留下锁文件；检测到 stale 后接管。
      await rm(lockPath, { force: true })
      try {
        await writeLockFile()
      } catch (retakeError) {
        // 接管竞态：别的进程抢先拿到锁 → 仍按「被占用」上报。
        if ((retakeError as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new SessionLockedError(options.id, lockPath)
        }
        throw storageErrorOf(retakeError, '获取会话锁失败')
      }
    }
    locked = true
  }

  async function writeLockFile(): Promise<void> {
    // 临时文件 + 硬链接原子占位，消除「先建空文件再异步写 PID」的空窗。
    const tmpPath = `${lockPath}.${process.pid}.tmp`
    await writeFile(tmpPath, String(process.pid), 'utf8')
    try {
      await link(tmpPath, lockPath)
    } finally {
      await rm(tmpPath, { force: true })
    }
  }

  async function isLockStale(): Promise<boolean> {
    const text = await readFile(lockPath, 'utf8').catch(() => '')
    const pid = Number.parseInt(text, 10)
    if (!Number.isInteger(pid) || pid <= 0) return true
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  }
}

/** 把底层 fs 异常包装成带原始 OS 错误码的 StorageError。 */
function storageErrorOf(error: unknown, action = '会话存储失败'): StorageError {
  const code = (error as NodeJS.ErrnoException).code ?? 'UNKNOWN'
  const detail = errorMessage(error)
  return new StorageError(`${action}（${code}）：${detail}`, code)
}
