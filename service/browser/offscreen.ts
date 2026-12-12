/**
 * Electron 离屏渲染引擎：BrowserApi 的无状态实现（契约见 @pkg/tools/types.ts）。
 *
 * 每次 render 建一个独立隐藏 BrowserWindow，用完即毁；全部窗口共用一个内存 partition：
 * cookie/缓存与应用窗口隔离，退出即清，不落盘。
 * 截图走 capturePage({ stayHidden: true })——Electron 官方的隐藏窗口截图通道，窗口全程不上屏。
 * 请求守卫见 guard.ts（SSRF）；页面 JS 在沙箱内运行，外部内容是数据不是指令。
 */

import { BrowserWindow, session } from 'electron'
import { errorMessage } from '@pkg/errors'
import { isBlockedRequestUrl } from './guard.ts'
import type { BrowserApi, BrowserRenderInput, BrowserRenderResult } from '@pkg/tools'
import type { Session } from 'electron'

/** 内存 partition（无 persist: 前缀）：与应用会话隔离，退出即清。 */
const PARTITION = 'bologv-browser'
/** 视口尺寸，也是截图尺寸。 */
const VIEWPORT_WIDTH = 1280
const VIEWPORT_HEIGHT = 800
const DEFAULT_TIMEOUT_MS = 30_000
/** waitFor 轮询间隔。 */
const POLL_INTERVAL_MS = 200
/** 超时尾部预留的提取/截图预算：waitFor 须在硬超时前让位，否则整体被判超时。 */
const EXTRACT_RESERVE_MS = 2_000
/** 截图前的静置时间：给字体加载与首帧合成留余地。 */
const SETTLE_MS = 500

export function createBrowserApi(): BrowserApi {
  // 懒初始化：boot 只拿能力对象，Electron session 在首次 render 时创建（此时 app 必然已 ready）。
  let guarded: Session | undefined

  return {
    async render(input) {
      guarded ??= createGuardedSession()
      return renderPage(input)
    },
  }
}

// —— 会话守卫 ——

function createGuardedSession(): Session {
  const ses = session.fromPartition(PARTITION)
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: isBlockedRequestUrl(details.url) })
  })
  // 无人值守渲染：拒绝页面一切权限请求（摄像头/麦克风/地理位置等），并阻断顺手下载。
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.on('will-download', (event) => event.preventDefault())
  return ses
}

// —— 离屏渲染 ——

async function renderPage(input: BrowserRenderInput): Promise<BrowserRenderResult> {
  const { url, waitFor, screenshot = false, signal } = input
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  signal?.throwIfAborted()
  if (isBlockedRequestUrl(url)) {
    throw new Error(`目标地址被安全策略拦截（本机/私网或非 http 协议）：${url}`)
  }

  const win = new BrowserWindow({
    show: false,
    width: VIEWPORT_WIDTH,
    height: VIEWPORT_HEIGHT,
    // 宽高按内容区算：视口即 1280×800 DIP，不含窗框（HiDPI 下截图按物理像素输出）。
    useContentSize: true,
    webPreferences: {
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // 隐藏窗口默认被节流定时器，SPA 异步渲染会变慢；关掉。
      backgroundThrottling: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.setAudioMuted(true)
  // 无人值守：页面 beforeunload 不得阻止关窗（preventDefault 即忽略其挽留）。
  win.webContents.on('will-prevent-unload', (event) => event.preventDefault())

  const startedAt = Date.now()
  let timedOut = false
  // 硬超时 / 取消：stop() 让挂起的 loadURL 立即 reject，再 graceful close。
  // 不用 destroy()：Electron 44 下 destroy 会破坏后续新窗口的导航（第二次 loadURL 必 ERR_FAILED，
  // 长序列甚至整进程崩溃）；close 走正常关窗流程，实测后续导航不受影响。
  const shutdown = (): void => { win.webContents.stop(); win.close() }
  const timer = setTimeout(() => { timedOut = true; shutdown() }, timeoutMs)
  signal?.addEventListener('abort', shutdown, { once: true })

  try {
    await win.loadURL(url)

    let waitForMatched = true
    if (waitFor !== undefined) {
      waitForMatched = await waitForSelector(win, waitFor, startedAt + timeoutMs - EXTRACT_RESERVE_MS)
    }

    const html: string = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
    const result: BrowserRenderResult = { url: win.webContents.getURL(), html, waitForMatched }

    if (screenshot) {
      await sleep(SETTLE_MS)
      const image = await win.webContents.capturePage(undefined, { stayHidden: true })
      if (image.isEmpty()) throw new Error('截图失败：页面未产生可见帧')
      const size = image.getSize()
      result.screenshot = {
        mime: 'image/png',
        base64: image.toPNG().toString('base64'),
        width: size.width,
        height: size.height,
      }
    }
    return result
  } catch (error) {
    // 用户取消：原样抛出，循环按 run/aborted 收尾（见 ToolExecution.signal 约定）。
    if (signal?.aborted === true) throw error
    if (timedOut) throw new Error(`渲染超时（${timeoutMs}ms）：${url}`)
    throw new Error(`页面加载失败：${errorMessage(error)}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', shutdown)
    // 等 closed 落定再返回：确保下一次 render 的新窗口不受本次关窗 teardown 影响。
    if (!win.isDestroyed()) {
      await new Promise<void>((resolve) => { win.once('closed', () => resolve()); win.close() })
    }
  }
}

/** 轮询选择器出现；到 deadline 仍未出现返回 false（由调用方决定是否注明）。 */
async function waitForSelector(win: BrowserWindow, selector: string, deadline: number): Promise<boolean> {
  // JSON.stringify 把选择器嵌成字符串字面量：引号/换行被转义，模型输入无法拼接脚本。
  const script = `!!document.querySelector(${JSON.stringify(selector)})`
  while (Date.now() < deadline) {
    if (await win.webContents.executeJavaScript(script) === true) return true
    await sleep(POLL_INTERVAL_MS)
  }
  return false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
