<script setup lang="ts">
/**
 * 一轮的执行计划：按项展示待执行 / 进行中 / 完成 / 失败，中止时附上原因。
 * 运行中展开；结束即收起，与过程块保持同一交互。
 */
import { computed } from 'vue'
import Collapsible from '@ui/components/common/Collapsible.vue'
import ReasoningRow from '../process/ReasoningRow.vue'

import type { PlanView } from '../projection.ts'

//states
const props = defineProps<{ plan: PlanView; active: boolean; sessionId: string | null }>()

//computed
const doneCount = computed(() => props.plan.items.filter((item) => item.status === 'done').length)
</script>

<template>
  <Collapsible class="plan" :open="active">
    <template #summary>
      <span class="title">计划</span>
      <span class="meta">{{ doneCount }}/{{ plan.items.length }}</span>
    </template>
    <ReasoningRow v-if="plan.reasoning !== undefined" :session-id="sessionId" :seq="plan.reasoning.seq" />
    <ol class="items">
      <li v-for="item in plan.items" :key="item.id" :class="item.status">
        <span class="mark" aria-hidden="true" />
        <span class="name">{{ item.title }}</span>
      </li>
    </ol>
    <p v-if="plan.note !== undefined" class="note">{{ plan.note }}</p>
  </Collapsible>
</template>

<style scoped lang="scss">
.plan {
  :deep(summary) {
    gap: 0.8rem;
    padding: 0.4rem 0;
    color: var(--dim);

    &:hover,
    &:focus-visible {
      color: var(--muted);
    }
  }

  .title {
    font: 1.2rem var(--mono);
  }

  .meta {
    color: var(--dim);
    font: 1.1rem var(--mono);
  }

  .items {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin: 0;
    padding: 0.4rem 0 0.2rem 0.4rem;
    list-style: none;

    li {
      display: flex;
      align-items: baseline;
      gap: 0.8rem;
      color: var(--dim);

      .name {
        white-space: pre-wrap;
        word-break: break-word;
      }

      .mark {
        flex: none;
        width: 0.6rem;
        height: 0.6rem;
        border-radius: 99.9rem;
        background: transparent;
        box-shadow: inset 0 0 0 0.1rem var(--dim);
        transform: translateY(-0.05rem);
      }

      &.running {
        .name {
          color: var(--text);
        }

        .mark {
          background: var(--accent);
          box-shadow: none;
        }
      }

      &.done {
        .name {
          color: var(--muted);
        }

        .mark {
          background: var(--ok);
          box-shadow: none;
        }
      }

      &.failed {
        .name {
          color: var(--fail);
        }

        .mark {
          background: var(--fail);
          box-shadow: none;
        }
      }
    }
  }

  .note {
    margin: 0.4rem 0 0;
    padding-left: 0.4rem;
    color: var(--dim);
    font: 1.1rem var(--mono);
  }
}
</style>
