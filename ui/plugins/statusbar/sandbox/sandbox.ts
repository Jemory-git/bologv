import type { Plugin } from '@pkg/cordis'
import { statusbarItems } from '@ui/slots'
import SandboxItem from './SandboxItem.vue'

export const sandboxItem: Plugin = {
  name: 'sandbox-item',
  apply(ctx) {
    ctx.effect(statusbarItems.register(SandboxItem, () => ({})))
  },
}