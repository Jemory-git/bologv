/**
 * 渲染进程入口：纯组装。
 *
 * 只负责：
 *   1. 创建 Cordis 根 ctx 与 Pinia；
 *   2. use(pluginRegistry) —— 固定插件装配与其余插件启停都由它负责；
 *   3. 从 renderer 服务拿到挂载入口，挂载 Vue。
 *
 * 会话恢复（事件缓冲、历史列表、初始会话选中）不属于组装层，
 * 见 App.vue 调用的 @ui/composables/session-restore.ts。
 */

import './styles/index.scss'
import { createPinia } from 'pinia'
import { createRoot } from '@pkg/cordis'
import { errorMessage } from '@pkg/errors'
import { pluginRegistry } from './plugins/core/plugin-registry.ts'
import { RENDERER_SERVICE } from './renderer/vue-renderer.ts'

import type { UiPluginEvents } from './events.ts'
import type { RendererService } from './renderer/vue-renderer.ts'

async function main(): Promise<void> {
  const rootCtx = createRoot<UiPluginEvents>()
  // beforeunload 无法 await；UI 侧清理（卸载 Vue、注销插槽）是同步的，fire-and-forget 即可。
  window.addEventListener('beforeunload', () => void rootCtx.close())

  const pinia = createPinia()

  // 插件树全部装配完成后 registry 才 resolve，renderer 服务此时必然就绪。
  await rootCtx.use(pluginRegistry)

  const renderer = rootCtx.require<RendererService>(RENDERER_SERVICE)
  renderer.mount((app) => app.use(pinia))
}

/**
 * 启动失败兜底：此时 Vue 尚未挂载，store / 组件都不可用，
 * 只能用最小 DOM 覆盖层告知原因，否则表现为无声白屏。
 * 页面内能渲染的错误一律由插件页/状态栏就近展示，不走这里。
 */
function showFatalError(error: unknown): void {
  console.error('[ui] bootstrap failed:', error)
  const overlay = document.createElement('div')
  overlay.textContent = `应用启动失败：${errorMessage(error)}`
  overlay.setAttribute('style', [
    'position:fixed', 'inset:0', 'display:grid', 'place-items:center',
    'padding:4rem', 'background:#1b1b1f', 'color:#f2f2f5',
    'font:1.4rem/1.8 system-ui, sans-serif', 'white-space:pre-wrap', 'z-index:99999',
  ].join(';'))
  document.body.appendChild(overlay)
}

void main().catch(showFatalError)
