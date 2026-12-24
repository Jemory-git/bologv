/**
 * 观察工具调用：新出现的调用行初始是展开还是收起。
 *
 * 纯 Pinia store。状态栏插件 observeToolCallPlugin 负责切换，ToolCallRow 在出现时读取一次：
 * 开启则先展开、拿到结果即收起；关闭则默认收起。
 * 切换只作用于新出现的行，不回填已渲染的存量行。
 * 插件停用时由条目组件归零，开关消失后不再残留影响对话区。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useObserveToolCallStore = defineStore('observe-tool-call', () => {
  //states
  const observing = ref(false)

  //methods
  function toggle(): void {
    observing.value = !observing.value
  }

  function reset(): void {
    observing.value = false
  }

  return { observing, toggle, reset }
})
