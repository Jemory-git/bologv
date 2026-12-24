import type { Plugin } from '@pkg/cordis'
import { statusbarItems } from '@ui/slots'
import Reload from './Reload.vue'

export const reloadPlugin: Plugin = {
  name: 'statusbar-reload',
  apply(ctx) {
    ctx.effect(statusbarItems.register(Reload, () => ({})))
  },
}
