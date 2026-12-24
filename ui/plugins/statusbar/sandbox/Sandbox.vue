<script setup lang="ts">
/**
 * 状态栏保护徽标：沙箱正常时低调，降级/关闭时警示。
 * fail-closed 的 UI 义务：绝不把「没有保护」显示成「有保护」。
 */
import { computed } from 'vue'
import { useSandboxStore } from '@ui/stores/sandbox.ts'

const sandbox = useSandboxStore()

const view = computed<{ text: string; tone: 'ok' | 'warn' | 'fail'; title: string } | null>(() => {
  const status = sandbox.status
  if (status === null) return null
  if (sandbox.switching) {
    return { text: '沙箱切换中', tone: 'warn', title: '档位切换生效中，状态稍后更新' }
  }
  if (status.mode === 'off') {
    return { text: '沙箱关闭', tone: 'fail', title: '命令不经系统级隔离直接执行' }
  }
  if (status.level === 'initializing') {
    return { text: '沙箱初始化中', tone: 'warn', title: '系统级沙箱正在重新初始化：命令会等待完成，危险操作逐次征询' }
  }
  if (status.level === 'degraded') {
    // reason 有值＝初始化失败/平台不支持；无值才是待启动（fail-closed 的 UI 义务）。
    if (status.reason === undefined && !status.initialized) {
      return { text: '沙箱待启动', tone: 'ok', title: '首条消息时初始化系统级沙箱；生效前危险操作逐次征询' }
    }
    return {
      text: '沙箱不可用',
      tone: 'warn',
      title: `系统级沙箱不可用，危险操作靠审批兜底${status.reason !== undefined ? `：${status.reason}` : ''}`,
    }
  }
  const modeLabel = status.mode === 'readonly' ? '全盘只读' : '工作区可写'
  return { text: `沙箱 · ${modeLabel}`, tone: 'ok', title: '命令在系统级受限进程内执行' }
})
</script>

<template>
  <span v-if="view !== null" class="item" :class="view.tone" :title="view.title">{{ view.text }}</span>
</template>

<style scoped>
.item {
  font-weight: 600;
}

.item.ok {
  color: var(--muted);
}

.item.warn {
  color: var(--warn);
}

.item.fail {
  color: var(--fail);
}
</style>