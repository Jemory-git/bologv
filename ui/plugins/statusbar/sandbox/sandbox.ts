import type { Plugin } from '@pkg/cordis'
import { statusbarItems } from '@ui/slots'
import Sandbox from './Sandbox.vue'

export const sandboxPlugin: Plugin = {
  name: 'statusbar-sandbox',
  apply(ctx) {
    ctx.effect(statusbarItems.register(Sandbox, () => ({})))
  },
}
