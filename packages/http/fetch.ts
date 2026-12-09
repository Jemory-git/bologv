/**
 * HTTP 基础封装：统一错误处理 + 可选超时 + 可选调用记录。
 * 不是 plugin——这是纯工具函数，不需要 Cordis 注入；日志实现由调用方传入。
 */

import type { LogData, ScopedLog } from '@pkg/log/types.ts'
import { HttpError, TimeoutError } from './errors.ts'

/** 单条调用记录的预览上限：够看清 prompt / 错误体，又不至于把整段 base64 写进日志。 */
const MAX_LOG_CHARS = 20

/** 内嵌图片（data URL）：生图请求会带整张参考图，原样写日志会让一条记录上兆。 */
const DATA_URL = /data:[^;,\s]+;base64,[A-Za-z0-9+/=]+/g

export interface FetchOptions {
  /** HTTP method，默认 POST。 */
  method?: string
  /** 已序列化的 JSON 请求体。 */
  body?: string
  /** 额外 headers；会与内部默认 headers 合并。 */
  headers?: Record<string, string>
  /** 超时毫秒数；超时抛 TimeoutError。不设则永不超时。 */
  timeoutMs?: number
  /** 外部取消信号（如用户取消本轮）；与 timeoutMs 合成一个信号，取消时原样抛 AbortError。 */
  signal?: AbortSignal
  /**
   * 调用记录：传入后每次请求结束写一条（成功 info / 失败 error）。
   * 只记 method、URL、耗时、状态与请求/响应预览；headers 一并不记，避免密钥进日志。
   */
  log?: ScopedLog
}

export async function fetchWithError(url: string, options: FetchOptions = {}): Promise<Response> {
  // 超时与外部取消共用 fetch 的 signal：任一触发都中止请求。
  // 区分方式看 deadline 是否已 abort——它的 reason 是 TimeoutError，而用户取消不是超时。
  const deadline = options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal === undefined
    ? deadline
    : deadline === undefined
      ? options.signal
      : AbortSignal.any([options.signal, deadline])

  const call: CallLog = {
    log: options.log,
    method: options.method ?? 'POST',
    url,
    startedAt: Date.now(),
    request: previewOf(options.body),
  }

  try {
    const resp = await fetch(url, {
      method: call.method,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      body: options.body,
      signal,
    })

    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw new HttpError(resp.status, text, `HTTP ${resp.status}: ${text || resp.statusText}`)
    }

    await logSuccess(call, resp)
    return resp
  } catch (error) {
    const normalized = deadline?.aborted === true ? new TimeoutError(options.timeoutMs!) : error
    logFailure(call, normalized)
    throw normalized
  }
}

/** 便捷方法：fetchWithError → parse JSON。 */
export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const resp = await fetchWithError(url, options)
  return (await resp.json()) as T
}

// —— 调用记录 ——

/** 一次请求的记录 context：请求前的已知信息，成功与失败共用。 */
interface CallLog {
  log: ScopedLog | undefined
  method: string
  url: string
  startedAt: number
  request: string | undefined
}

async function logSuccess(call: CallLog, resp: Response): Promise<void> {
  if (call.log === undefined) return
  const ms = Date.now() - call.startedAt
  try {
    // clone 后再读：原 response 的 body 仍可被调用方消费；大响应也只取前一段预览。
    const response = previewOf(await resp.clone().text())
    call.log.info(`${call.method} ${call.url} → ${resp.status}`, withDefined({ ms, status: resp.status, request: call.request, response }))
  } catch {
    // 记录失败不能影响请求本身。
  }
}

function logFailure(call: CallLog, error: unknown): void {
  if (call.log === undefined) return
  const detail: LogData = { ms: Date.now() - call.startedAt, request: call.request }
  if (error instanceof HttpError) {
    detail.status = error.status
    detail.response = previewOf(error.body)
  } else {
    detail.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  }
  call.log.error(`${call.method} ${call.url} ✗ ${describe(error)}`, withDefined(detail))
}

/** 失败原因的短标签，只用于消息行；细节在 data 里。 */
function describe(error: unknown): string {
  if (error instanceof HttpError) return `HTTP ${error.status}`
  if (error instanceof TimeoutError) return 'timeout'
  return error instanceof Error ? error.name : 'error'
}

/** 折叠内嵌 base64 并截断，保证一条记录不会因为一张图变成几兆。 */
function previewOf(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  const compact = value.replace(DATA_URL, (match) => `<base64 ${match.length} chars>`)
  return compact.length > MAX_LOG_CHARS ? `${compact.slice(0, MAX_LOG_CHARS)}…（共 ${compact.length} 字符）` : compact
}

/** 丢掉值为 undefined 的字段，避免记录里出现一排 null 占位。 */
function withDefined(data: LogData): LogData {
  const result: LogData = {}
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) result[key] = value
  }
  return result
}
