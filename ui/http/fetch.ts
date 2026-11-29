/**
 * 前端 HTTP 客户端。
 *
 * 纯 transport 层：发请求 + 解析 JSON 返回。
 * 不解释 service 层的业务契约（code / msg / errCode），
 * 那些由调用方自己根据需要判断。
 *
 * 传输失败（网络中断 / HTTP 非 200 / 响应体非法 JSON）也归一成 code:-1 的合成
 * envelope，并把原因写入 msg —— 与 service 的业务错误共用同一种读法：
 * 调用方只看 body.code，展示错误时只看 body.msg。
 * tuple 第一项是原始 Error，保留给日志/调试，UI 展示不需要它。
 *
 * 返回 tuple [Error | null, Body<T>, Response | null]：
 *   - code !== 0 → 失败（传输层或业务层），原因在 msg
 *   - 第三项仅在拿到真实响应时存在，网络层失败时为 null
 *
 * 一切异常在本层吸收为 tuple，调用方保持无 try/catch 的扁平控制流。
 *
 * base URL 用 window.location.origin：
 *   - 开发环境 → Vite dev server，由 vite proxy 转发 /api → Koa
 *   - 生产环境 → Electron 内嵌的 Koa（serve 静态 + /api）
 */

type Body<T> = ResponseBody<T>

type AppFetchReturn<T> = Promise<[Error | null, Body<T>, Response | null]>

type AppFetchOptions = {
  url: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  params?: Record<string, any>
  body?: any
  headers?: Record<string, string>
  stream?: boolean
}

export async function appFetch<T>(options: AppFetchOptions): AppFetchReturn<T> {
  try {
    const url = new URL(options.url, window.location.origin)

    if (options.params) {
      Object.entries(options.params).forEach(([k, v]) => {
        if (v != undefined && v !== '') {
          url.searchParams.set(k, v) // URLSearchParams.set() 自动 encode
        }
      })
    }

    const isFormData = options.body instanceof FormData

    const res = await fetch(url.toString(), {
      method: options.method || 'GET',
      headers: {
        ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
        ...(options.headers || {}),
      },
      body: options.body && options.method !== 'GET'
        ? isFormData ? options.body : JSON.stringify(options.body)
        : undefined,
    })

    // 流式响应：不走 JSON 解析，直接把 Response 交给调用方处理
    if (options.stream) {
      return [null, { code: 0, msg: '' }, res]
    }

    // 非 2xx：系统性错误以真实 5xx + 可读 msg 返回，优先采用服务端消息；
    // 其余（含未预期 500 的 { error }）兜底展示 HTTP 状态。
    if (!res.ok) {
      const status = `HTTP ${res.status}`
      const detail = await readErrorBody(res)
      const msg = detail.msg ?? detail.error ?? status
      return [new Error(status), { code: -1, msg, errCode: detail.errCode }, res]
    }

    return [null, (await res.json()) as Body<T>, res]
  } catch (error) {
    // 网络中断、响应体截断 / 非法 JSON 等：归一为 tuple，不让异常穿透到调用方
    const err = error instanceof Error ? error : new Error(String(error))
    return [err, { code: -1, msg: err.message }, null]
  }
}

/** 读取非 2xx 响应体的可读消息；非 JSON / 读取失败时返回空对象。 */
async function readErrorBody(res: Response): Promise<{ msg?: string; error?: string; errCode?: number }> {
  try {
    const parsed = (await res.json()) as Partial<ResponseBody> & { error?: unknown }
    const detail: { msg?: string; error?: string; errCode?: number } = {}
    if (typeof parsed.msg === 'string' && parsed.msg !== '') detail.msg = parsed.msg
    if (typeof parsed.error === 'string' && parsed.error !== '') detail.error = parsed.error
    if (typeof parsed.errCode === 'number') detail.errCode = parsed.errCode
    return detail
  } catch {
    return {}
  }
}

export const http = {
  get<T>(url: string, params?: Record<string, any>): AppFetchReturn<T> {
    return appFetch({ url, method: 'GET', params })
  },
  post<T>(url: string, body?: any): AppFetchReturn<T> {
    return appFetch({ url, method: 'POST', body })
  },
  put<T>(url: string, body?: any): AppFetchReturn<T> {
    return appFetch({ url, method: 'PUT', body })
  },
  patch<T>(url: string, body?: any): AppFetchReturn<T> {
    return appFetch({ url, method: 'PATCH', body })
  },
  delete<T>(url: string, params?: Record<string, any>): AppFetchReturn<T> {
    return appFetch({ url, method: 'DELETE', params })
  },
  streamGet<T>(url: string, params?: Record<string, any>): AppFetchReturn<T> {
    return appFetch({ url, method: 'GET', params, stream: true })
  },
  streamPost<T>(url: string, body?: any): AppFetchReturn<T> {
    return appFetch({ url, method: 'POST', body, stream: true })
  },
}
