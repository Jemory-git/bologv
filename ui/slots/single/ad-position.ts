import { SingleSlot } from '../slots.ts'

export const adPositionSlot = new SingleSlot<object>({
  id: 'ad.position',
  label: '侧边栏广告位',
  description: '左侧边栏底部的单选广告位：可注册多个候选，同一时间只显示一个，后注册者优先。',
  access: 'builtin-only',
  usage: "import { adPositionSlot } from '@ui/slots'",
})
