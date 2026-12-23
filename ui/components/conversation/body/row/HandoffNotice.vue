<script setup lang="ts">
/**
 * 移交分隔：会话在两次运行之间换了接手 agent。
 *
 * 只展示「谁交给谁」，名称由 agent 目录解析——事件里只存 id，
 * 这样改名或重新注册 agent 时历史不会留下旧名字。
 */
import { computed } from 'vue'
import { useAgentsStore } from '@ui/stores/agents.ts'

const props = defineProps<{ from: string; to: string; reason?: string }>()

//states
const agents = useAgentsStore()

//computed
const fromName = computed(() => agents.nameOf(props.from))
const toName = computed(() => agents.nameOf(props.to))
</script>

<template>
  <div class="handoff">
    <span class="line" aria-hidden="true"></span>
    <span class="label">已从「{{ fromName }}」移交给「{{ toName }}」</span>
    <span class="line" aria-hidden="true"></span>
    <p v-if="reason !== undefined" class="reason">{{ reason }}</p>
  </div>
</template>

<style scoped lang="scss">
.handoff {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  padding: 0.6rem 0;

  .line {
    flex: 1;
    height: 1px;
    background: var(--line);
  }

  .label {
    color: var(--muted);
    font-size: 1.1rem;
    white-space: nowrap;
  }

  .reason {
    flex-basis: 100%;
    margin: 0;
    color: var(--muted);
    font-size: 1.05rem;
    text-align: center;
  }
}
</style>
