import type { Plugin } from '@pkg/cordis'
import { statusbarItems } from '@ui/slots'
import WorkingDir from './WorkingDir.vue'

export const workingDirPlugin: Plugin = {
  name: 'statusbar-working-dir',
  apply(ctx) {
    ctx.effect(statusbarItems.register(WorkingDir, () => ({})))
  },
}
