/**
 * 外置插件加载器：把 userData 里的一个插件目录变成可 use 的 Cordis Plugin。
 *
 * 通道：同源 HTTP 资源 + 动态 import。
 *   - 渲染进程没有 fs，源码由 Koa 从 userData/plugins 提供；
 *   - 同源 URL 命中 CSP `script-src 'self'`，不需要放宽安全策略；
 *   - 时间戳 query 破除 ESM 模块缓存，这就是「重载」的实现方式。
 *
 * 外置代码与 Vue / bundler 别名完全隔离：它只拿到 host API。
 * 面板内容有两种形态：
 *   mount(el)  —— 插件操作真实 DOM，生命周期由 ExternalViewHost 托管；
 *   component  —— 插件提供 Vue 组件，宿主用自己这份运行时渲染（见 vue-api.ts）。
 *
 * 信任模型：外置插件是「受信代码」，与应用同权限——这里不是沙箱。
 *   插件经动态 import 进入宿主同一个 JS realm，host API 只是调用契约，不构成权限边界：
 *   插件同样可以访问 window.bologv（Electron 桥）与同源的全部本地 HTTP API，
 *   同 realm 内不存在宿主守得住的秘密，收紧 host API 也改变不了这一点。
 *   因此启用必须经用户明示确认（见 plugins-page/ExternalTab.vue）；信任按 `id@version` 记录，
 *   只在首次启用或版本变化时重新询问——同版本反复启停不再打扰。
 *   注意：清单里 version 可选，无版本时信任只绑定 id，改动代码但未升版本不会再次询问。
 *   若未来要支持不可信插件，正解是跨 origin 沙箱 iframe + postMessage 的真隔离。
 */

import type { Context, Plugin } from '@pkg/cordis'
import type { ListSlot, SingleSlot } from '@ui/slots'
import type {
  ExternalHost,
  ExternalPluginMeta,
  ExternalPluginModule,
  ExternalViewHostProps,
  ExternalViewOptions,
} from './types.ts'
import PanelEntry from '@ui/components/sidebar/PanelEntry.vue'
import ExternalViewHost from '@ui/components/external/ExternalViewHost.vue'
import { PairSlot, SLOT_BY_ID } from '@ui/slots'
import { externalVueApi } from './vue-api.ts'

/** pair 条目 id 前缀：外置插件只提供插件内唯一的 id，避免和内置条目撞名。 */
const PAIR_ENTRY_PREFIX = 'external'

/** 同源资源地址；id 与文件名仍由服务端二次校验。 */
export function externalAssetUrl(id: string, file: string): string {
  return `/api/external-plugins/assets/${encodeURIComponent(id)}/${encodeURIComponent(file)}`
}

/** 动态 import 插件入口，校验 ABI 后包装成 Cordis Plugin。 */
export async function loadExternalPlugin(meta: ExternalPluginMeta): Promise<Plugin> {
  const specifier = `${externalAssetUrl(meta.id, meta.entry)}?t=${Date.now()}`
  const module = (await import(/* @vite-ignore */ specifier)) as { default?: unknown }

  const exported = module.default
  if (
    typeof exported !== 'object'
    || exported === null
    || typeof (exported as ExternalPluginModule).apply !== 'function'
  ) {
    throw new Error(`${meta.entry} 必须默认导出 { apply(host) }`)
  }
  const pluginModule = exported as ExternalPluginModule

  return {
    name: `external:${meta.id}`,
    apply: (ctx) => pluginModule.apply(createHostApi(ctx, meta)),
  }
}

/** 宿主能力：注册即 effect，随插件 ctx 一起回收。 */
function createHostApi(ctx: Context, meta: ExternalPluginMeta): ExternalHost {
  return {
    id: meta.id,
    version: meta.version ?? '0.0.0',
    vue: externalVueApi,
    ui: {
      register(slotId, options) {
        const slot = SLOT_BY_ID.get(slotId)
        if (slot === undefined) {
          throw new Error(`未知插槽 "${slotId}"`)
        }
        if (slot.meta.access !== 'external') {
          throw new Error(`插槽 "${slotId}" 未对外置插件开放`)
        }
        const viewProps = resolveViewProps(options)

        // pair 插槽 = 一个入口 + 一个视图：入口由宿主统一渲染，视图交给 ExternalViewHost。
        if (slot instanceof PairSlot) {
          const pairId = typeof options.id === 'string' ? options.id.trim() : ''
          const label = typeof options.label === 'string' ? options.label.trim() : ''
          if (pairId === '' || label === '') {
            throw new Error(`插槽 "${slotId}" 需要非空的 id 与 label`)
          }
          ctx.effect(
            slot.register(
              `${PAIR_ENTRY_PREFIX}:${meta.id}:${pairId}`,
              { component: PanelEntry, props: () => ({ label }) },
              { component: ExternalViewHost, props: () => viewProps },
            ),
          )
          return
        }

        // list / single 插槽只需视图内容；渲染方固定是 ExternalViewHost，
        // 条目 props 的具体泛型与此无关，在这里擦除。
        const target = slot as ListSlot<object> | SingleSlot<object>
        ctx.effect(target.register(ExternalViewHost, () => viewProps))
      },
      injectStyle(css) {
        if (typeof css !== 'string' || css.trim() === '') return
        const style = document.createElement('style')
        style.dataset.externalPlugin = meta.id
        style.textContent = css
        document.head.append(style)
        ctx.effect(() => style.remove())
      },
    },
    log: (...args) => console.log(`[external:${meta.id}]`, ...args),
  }
}

/** 校验视图内容形态并归一为 ExternalViewHost 的 props；mount 与 component 恰好给一个。 */
function resolveViewProps(options: ExternalViewOptions): ExternalViewHostProps {
  if (options.mount !== undefined && options.component !== undefined) {
    throw new Error('mount 与 component 只能二选一')
  }
  if (typeof options.mount === 'function') return { mount: options.mount }
  if (options.component !== undefined) return { component: options.component }
  throw new Error('需要提供 mount 或 component')
}
