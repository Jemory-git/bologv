<script setup lang="ts">
/**
 * 本轮尚无任何助手事件时的状态行。
 * 文案来自运行态快照，而不是固定的一句「正在处理」——等待模型、跑工具都可区分。
 */
import { computed } from 'vue'
import { useRunStore } from '@ui/stores/run.ts'
import { RUN_STATUS_FALLBACK, runStatusLabel } from './run-status-label.ts'

//states
const props = defineProps<{ sessionId: string | null }>()
const run = useRunStore()

//computed
const label = computed(() => runStatusLabel(run.statusOf(props.sessionId)) ?? RUN_STATUS_FALLBACK)
</script>

<template>
  <div class="turn-status">
    <span class="dot" aria-hidden="true" />
    {{ label }}
  </div>
</template>

<style scoped lang="scss">
.turn-status {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  color: var(--muted);
  font-size: 1.2rem;
}

.dot {
  width: 0.7rem;
  height: 0.7rem;
  border-radius: 99.9rem;
  background: var(--accent);
}

@media (prefers-reduced-motion: no-preference) {
  .dot {
    animation: pulse 1.1s ease-in-out infinite;
  }

  @keyframes pulse {

    0%,
    100% {
      opacity: 0.35;
    }

    50% {
      opacity: 1;
    }
  }
}
</style>
