import type { Plugin } from '@pkg/cordis'
import { statusbarItems } from '@ui/slots'
import Version from './Version.vue'

export const versionPlugin: Plugin = {
  name: 'statusbar-version',
  apply(ctx) {
    ctx.effect(statusbarItems.register(Version, () => ({})))
  },
}
