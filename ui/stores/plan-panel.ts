/** 浮动计划面板的 UI 状态；计划内容始终从会话事件投影，不在 store 另存一份。 */

import { defineStore } from 'pinia'
import { ref } from 'vue'

export const usePlanPanelStore = defineStore('plan-panel', () => {
  // states
  const pinned = ref(false)
  const selectedPlanId = ref<string | null>(null)
  const expandedItemIds = ref<ReadonlySet<string>>(new Set())

  // methods
  function select(planId: string | null): void {
    selectedPlanId.value = planId
  }

  function open(planId: string): void {
    selectedPlanId.value = planId
    pinned.value = true
  }

  function togglePinned(): void {
    pinned.value = !pinned.value
  }

  function setItemExpanded(key: string, expanded: boolean): void {
    const next = new Set(expandedItemIds.value)
    if (expanded) next.add(key)
    else next.delete(key)
    expandedItemIds.value = next
  }

  // expose
  return { pinned, selectedPlanId, expandedItemIds, select, open, togglePinned, setItemExpanded }
})
