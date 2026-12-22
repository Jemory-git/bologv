/**
 * Electron 生命周期封装：app.whenReady() 里的一切。
 *
 * 包括：
 *   - registerIpc()  — 只注册纯 Electron 信息的 handler
 *   - 创建 BrowserWindow
 *   - Cordis 事件 → Electron broadcast 转发
 *   - app 生命周期监听（activate / window-all-closed）
 *
 * 这是唯一调用 app.whenReady() 的地方。
 */

import { app, BrowserWindow, dialog } from 'electron'
import { errorMessage } from '@pkg/errors'
import { createWindow, broadcast } from './main/window.ts'
import { registerIpc } from './main/ipc.ts'
import { watchPluginSources } from '../service/external-plugins/watch.ts'
import { teardown } from '../boot/index.ts'
import type { Booted } from '../service/context.ts'
import { IPC } from './types/ipc.ts'
import type { Server } from 'node:http'

export interface RunOptions {
  server: Server
  booted: Booted
  preloadPath: string
  getUiUrl(): string
}

export function run(options: RunOptions): void {
  void app.whenReady().then(async () => {
    const uiUrl = options.getUiUrl()
    registerIpc({ uiUrl })

    // Cordis 会话事件 → Electron window broadcast
    // （插件装配事件不进 UI，由 boot 统一写日志。）
    options.booted.root.on('session/event', (event) => broadcast(IPC.sessionEvent, event))

    // 运行态是瞬时快照，不进会话日志，走独立通道——UI 不必解析事件去猜「现在在做什么」。
    options.booted.root.on('run/status', (status) => broadcast(IPC.runStatus, status))

    // 沙箱保护状态同为瞬时快照：降级（审批模式）必须让 UI 立即明示，走独立通道。
    options.booted.root.on('sandbox/status', (status) => broadcast(IPC.sandboxStatus, status))

    // 审批挂起清单全量快照：内联审批卡判活用，任何会话新增/结算都同步到所有窗口。
    options.booted.root.on('approval/pending', (requests) => broadcast(IPC.approvalPending, requests))

    // 开发模式：插件源码变动 → 通知渲染进程自动重扫并重载
    const stopWatching = process.env.NODE_ENV === 'production'
      ? undefined
      : watchPluginSources(() => broadcast(IPC.pluginsChanged, Date.now()))

    createWindow({ uiUrl, preloadPath: options.preloadPath })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow({ uiUrl, preloadPath: options.preloadPath })
      }
    })

    app.on('window-all-closed', () => {
      stopWatching?.()
      void teardown().finally(() => {
        app.quit()
        // keep-alive 连接会拖住 close()；先断开全部连接再关闭。
        options.server.closeAllConnections()
        options.server.close()
      })
    })
  })
}

/** 启动失败兜底：关掉已起的 service，弹框告知用户，退出应用。Electron API 统一收在生命周期层。 */
export function abortStartup(error: unknown, server?: Server): void {
  const message = errorMessage(error)
  console.error('[startup] failed:', error)
  server?.closeAllConnections()
  server?.close()
  void app.whenReady().then(() => {
    dialog.showErrorBox('启动失败', message)
    app.quit()
  })
}
