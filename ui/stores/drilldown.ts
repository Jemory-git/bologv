/**
 * 下钻目标：当前在只读模态里查看的子会话。
 *
 * ToolCallRow 深处对话树，逐层 emit 会污染四个组件；
 * 全局一个目标即可——App.vue 据此挂模态，工具卡只调 open。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useDrilldownStore = defineStore('drilldown', () => {
  //states
  const sessionId = ref<string | null>(null)

  //methods
  function open(id: string): void {
    sessionId.value = id
  }

  function close(): void {
    sessionId.value = null
  }

  //expose
  return { sessionId, open, close }
})
