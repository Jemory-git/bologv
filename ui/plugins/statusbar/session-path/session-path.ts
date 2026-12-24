import type { Plugin } from '@pkg/cordis'
import { statusbarItems } from '@ui/slots'
import SessionPath from './SessionPath.vue'

export const sessionPathPlugin: Plugin = {
  name: 'statusbar-session-path',
  apply(ctx) {
    ctx.effect(statusbarItems.register(SessionPath, () => ({})))
  },
}
