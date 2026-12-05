import { shallowReactive } from 'vue'

/**
 * 主进程插件启停中的 id：模块级单例。
 *
 * 切换 Tab 会卸载 MainTab，但进行中的启停在重挂载后仍应保持禁用，避免重复请求；
 * 真正的串行保护在注册表（pending 集合），这里只给视觉反馈与顺手拦截。
 * 与 use-plugin-actions.ts 同一思路：UI 侧 busy 都是模块级，跨视图卸载保留。
 */
export const mainBusy = shallowReactive(new Set<string>())
