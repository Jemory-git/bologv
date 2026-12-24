/**
 * 状态栏观察工具调用条目：切换新出现的工具调用是否默认展开。
 */
import { statusbarItems } from '@ui/slots'
import ObserveToolCall from './ObserveToolCall.vue'

import type { Plugin } from '@pkg/cordis'

export const observeToolCallPlugin: Plugin = {
  name: 'statusbar-observe-tool-call',
  apply(ctx) {
    ctx.effect(statusbarItems.register(ObserveToolCall, () => ({})))
  },
}
