/**
 * 日志插件：唯一 provide('log')。
 *
 * 落盘形态：
 *   - NDJSON（一行一条），固定写到 <dir>/app.log —— 排障看的是「刚才那次」，
 *     不按天切文件，单文件便于 tail；
 *   - 一条一次 append 流式写入，不攒批：崩溃时最后一条也要留下。
 *
 * 三个边界：
 *   - 写日志失败绝不能反过来打断业务：IO 错误只打印到控制台，不向调用方抛；
 *   - 记录必须单行：JSON 序列化天然转义换行，避免破坏 NDJSON 的行结构；
 *   - 级别过滤在写入前完成，低于下限的记录连序列化都不做。
 *
 * 启动即写一条「日志已就绪」：日志是否可用不能取决于「恰好发生过一次调用」，
 * 否则「文件不存在」既可能表示没记，也可能表示没跑，排障时无法区分。
 *
 * 目录由组合根注入（与其他插件一致），本包不读环境、不认 Electron。
 */

import { createWriteStream, mkdirSync } from 'node:fs'
import type { WriteStream } from 'node:fs'
import { join } from 'node:path'
import type { PluginObject } from '@pkg/cordis'
import { LOG_SERVICE_NAME } from './types.ts'
import type { LogData, LogLevel, LogService, ScopedLog } from './types.ts'

/** 日志文件名；单文件追加，随应用长期累积。 */
export const LOG_FILE_NAME = 'app.log'

/** 级别序：只需比较大小，不暴露给调用方。 */
const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

/** 落盘的单行记录形状；键名固定，便于按字段过滤。 */
interface LogRecord {
  /** ISO 时间戳，含毫秒。 */
  ts: string
  level: LogLevel
  scope: string
  msg: string
  data?: LogData
}

interface PluginConfig {
  /** 日志目录；首次写入时按需创建。 */
  dir: string
  /** 记录级别下限；默认 info（debug 需显式开启）。 */
  level?: LogLevel
  /** 是否把同一条记录再打一份到控制台；默认 true，开发时不必去翻文件。 */
  mirrorConsole?: boolean
}

export const plugin: PluginObject = {
  name: 'log',
  apply(ctx, config) {
    const options = (config ?? {}) as unknown as PluginConfig
    if (typeof options.dir !== 'string' || options.dir === '') {
      throw new Error('log: config.dir is required')
    }

    const dir = options.dir
    // 生效阈值只算一次：过滤与启动记录共用同一份，避免日志里写的阈值和实际过滤的不一致。
    const level: LogLevel = options.level ?? 'info'
    const minLevel = LEVEL_ORDER[level]
    const mirror = options.mirrorConsole ?? true

    // 惰性打开：只创建服务不产生 effect，从未写过日志时不留空文件。
    let stream: WriteStream | undefined

    const open = (): WriteStream => {
      if (stream !== undefined) return stream
      mkdirSync(dir, { recursive: true })
      const created = createWriteStream(join(dir, LOG_FILE_NAME), { flags: 'a' })
      // 磁盘满、权限不足等写盘失败不能变成未捕获异常打穿进程。
      created.on('error', (error) => {
        console.error('[log] 写入日志失败：', error)
      })
      stream = created
      return created
    }

    const write = (scope: string, level: LogLevel, message: string, data?: LogData): void => {
      // 停用后旧句柄必须失效：调用方可能缓存过 logger，
      // 不能让它重新 open() 出无人回收的写流。
      if (ctx.isDisposed) return
      if (LEVEL_ORDER[level] < minLevel) return
      if (mirror) mirrorToConsole(level, scope, message, data)
      const record: LogRecord = {
        ts: new Date().toISOString(),
        level,
        scope,
        msg: message,
        ...(data !== undefined ? { data } : {}),
      }
      open().write(`${stringify(record)}\n`)
    }

    const logger = (name: string): ScopedLog => ({
      debug: (message, data) => write(name, 'debug', message, data),
      info: (message, data) => write(name, 'info', message, data),
      warn: (message, data) => write(name, 'warn', message, data),
      error: (message, data) => write(name, 'error', message, data),
    })

    ctx.provide<LogService>(LOG_SERVICE_NAME, { logger })
    // 启动记录：既证明管道可用，也把落盘位置与生效阈值写进日志本身，下一次不必再猜。
    logger('log').info('日志已就绪', { dir, level })
    // 卸载时收尾：等文件句柄真正关闭，停用完成后再启用才不会和旧写流抢占同一文件；
    // 写流不关闭也会让测试进程与热重载迟迟不退出。
    ctx.effect(() => {
      const closing = stream
      stream = undefined
      if (closing === undefined || closing.closed) return
      return new Promise<void>((resolve) => {
        closing.once('close', () => resolve())
        closing.end()
      })
    })
  },
}

/** 序列化失败（循环引用等）时丢弃 data，保住这条记录本身。 */
function stringify(record: LogRecord): string {
  try {
    return JSON.stringify(record)
  } catch {
    return JSON.stringify({ ...record, data: '<unserializable>' })
  }
}

function mirrorToConsole(level: LogLevel, scope: string, message: string, data?: LogData): void {
  const line = `[${level}] [${scope}] ${message}`
  if (level === 'error') console.error(line, data ?? '')
  else if (level === 'warn') console.warn(line, data ?? '')
  else console.log(line, data ?? '')
}
