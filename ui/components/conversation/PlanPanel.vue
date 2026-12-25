<script setup lang="ts">
/** 右侧浮动计划面板：窄条随 hover / focus 扩宽，可固定；计划内容直接从会话事件投影。 */
import { computed, ref, watch } from 'vue'
import { projectPlans } from '@pkg/session/plan.ts'
import ReasoningRow from '@ui/components/conversation/body/process/ReasoningRow.vue'
import { usePlanPanelStore } from '@ui/stores/plan-panel.ts'

import type { PlanItem, PlanItemDefinition, PlanRevisionChange } from '@pkg/session/plan.ts'
import type { ConversationEntry } from '@ui/types/view-model.ts'

// states
const props = defineProps<{ entries: readonly ConversationEntry[]; sessionId: string | null }>()
const panel = usePlanPanelStore()
const hovered = ref(false)
const focusedWithin = ref(false)
const menuOpen = ref(false)

// computed
const projection = computed(() => projectPlans(
  props.entries.flatMap((entry) => entry.kind === 'event' ? [entry.event] : []),
))
const selectedPlan = computed(() => {
  const plans = projection.value.plans
  return plans.find((plan) => plan.id === panel.selectedPlanId)
    ?? plans.find((plan) => plan.id === projection.value.activePlanId)
    ?? null
})
const expanded = computed(() => panel.pinned || hovered.value || focusedWithin.value || menuOpen.value)
const doneCount = computed(() => selectedPlan.value?.items.filter((item) => item.status === 'done').length ?? 0)

// methods
function itemKey(itemId: string): string {
  return `${selectedPlan.value?.id ?? ''}:${itemId}`
}

function statusLabel(status: PlanItem['status']): string {
  return {
    pending: '待执行',
    running: '进行中',
    paused: '已暂停',
    done: '已完成',
    failed: '失败',
  }[status]
}

function dependencyTitles(item: PlanItem): string {
  return item.dependencies.map((id) => selectedPlan.value?.items.find((candidate) => candidate.id === id)?.title ?? id).join('、')
}

function itemTitles(items: readonly PlanItemDefinition[]): string {
  return items.map((item) => `${item.id}「${item.title}」`).join('、')
}

function revisionChangeText(change: PlanRevisionChange): string {
  const labels = { title: '标题', goal: '目标', dependencies: '依赖' }
  return `${change.itemId}「${change.after.title}」：更新${change.fields.map((field) => labels[field]).join('、')}`
}

// events
function onFocusOut(event: FocusEvent): void {
  const element = event.currentTarget as HTMLElement
  if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return
  focusedWithin.value = false
  menuOpen.value = false
}

function onItemToggle(itemId: string, event: Event): void {
  panel.setItemExpanded(itemKey(itemId), (event.target as HTMLDetailsElement).open)
}

// hooks
watch(() => props.sessionId, () => {
  panel.select(null)
  menuOpen.value = false
})
</script>

<template>
  <aside
    v-if="selectedPlan !== null"
    class="plan-panel"
    :class="{ expanded }"
    :aria-expanded="expanded"
    aria-label="执行计划"
    tabindex="0"
    @pointerenter="hovered = true"
    @pointerleave="hovered = false"
    @focusin="focusedWithin = true"
    @focusout="onFocusOut"
    @keydown.esc="menuOpen = false"
  >
    <div v-if="!expanded" class="collapsed" aria-hidden="true">
      <span class="mark" />
      <span class="label">计划</span>
      <span class="progress">{{ doneCount }}/{{ selectedPlan.items.length }}</span>
    </div>

    <section v-else class="content">
      <header class="header">
        <div class="heading">
          <span class="title">执行计划</span>
          <span class="progress">{{ doneCount }}/{{ selectedPlan.items.length }}</span>
        </div>
        <div class="actions">
          <button v-if="projection.plans.length > 1" type="button" @click="menuOpen = !menuOpen">
            历史
          </button>
          <button type="button" :aria-pressed="panel.pinned" @click="panel.togglePinned">
            {{ panel.pinned ? '取消固定' : '固定' }}
          </button>
        </div>
      </header>

      <div v-if="menuOpen" class="history" role="menu">
        <button
          v-for="(plan, index) in projection.plans"
          :key="plan.id"
          type="button"
          role="menuitem"
          :class="{ selected: plan.id === selectedPlan.id }"
          @click="panel.select(plan.id); menuOpen = false"
        >
          计划 {{ index + 1 }} · 第 {{ plan.created.turn }} 轮
        </button>
      </div>

      <ReasoningRow
        v-if="selectedPlan.created.reasoning !== undefined"
        :session-id="sessionId"
        :seq="selectedPlan.created.seq"
        label="规划思路"
      />

      <ol class="items">
        <li v-for="item in selectedPlan.items" :key="item.id" :class="item.status">
          <details :open="panel.expandedItemIds.has(itemKey(item.id))" @toggle="onItemToggle(item.id, $event)">
            <summary>
              <span class="mark" aria-hidden="true" />
              <span class="name">{{ item.title }}</span>
              <span class="status">{{ statusLabel(item.status) }}</span>
            </summary>
            <div class="item-body">
              <p class="goal">{{ item.goal }}</p>
              <p v-if="item.dependencies.length > 0" class="detail">依赖：{{ dependencyTitles(item) }}</p>
              <p v-if="item.conclusion !== undefined" class="detail">结论：{{ item.conclusion }}</p>
              <p v-if="item.reason !== undefined" class="reason">{{ item.reason }}</p>
            </div>
          </details>
        </li>
      </ol>

      <section v-if="selectedPlan.revisions.length > 0" class="revisions">
        <h3>修订历史</h3>
        <details v-for="(revision, index) in selectedPlan.revisions" :key="revision.event.seq">
          <summary>修订 {{ index + 1 }} · 第 {{ revision.event.turn }} 轮</summary>
          <div class="revision-body">
            <p class="revision-reason">{{ revision.event.reason }}</p>
            <p v-if="revision.orderChanged">调整了计划项顺序。</p>
            <p v-if="revision.addedItems.length > 0">新增：{{ itemTitles(revision.addedItems) }}</p>
            <p v-if="revision.removedItems.length > 0">移除：{{ itemTitles(revision.removedItems) }}</p>
            <p v-for="change in revision.changedItems" :key="change.itemId">
              {{ revisionChangeText(change) }}
            </p>
            <p v-if="revision.invalidatedItems.length > 0" class="invalidated">
              重新执行：{{ itemTitles(revision.invalidatedItems) }}
            </p>
            <ReasoningRow
              v-if="revision.event.reasoning !== undefined"
              :session-id="sessionId"
              :seq="revision.event.seq"
              label="修订思路"
            />
          </div>
        </details>
      </section>

      <p v-if="selectedPlan.aborted !== null" class="abort">{{ selectedPlan.aborted.text }}</p>
    </section>
  </aside>
</template>

<style scoped lang="scss">
.plan-panel {
  position: absolute;
  z-index: 20;
  top: 1.6rem;
  right: 1.6rem;
  width: 5.2rem;
  max-height: calc(100% - 14rem);
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--bar) transparent;
  border: 0.1rem solid var(--line);
  border-radius: 0.8rem;
  background: var(--panel);
  box-shadow: 0 0.8rem 2.4rem rgba(0, 0, 0, 0.28);
  outline: none;
  transition: width 160ms ease;

  &.expanded {
    width: min(36rem, calc(100% - 3.2rem));
  }

  .collapsed {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: 1.2rem 0;
    color: var(--muted);

    .mark {
      width: 0.7rem;
      height: 0.7rem;
      border-radius: 99.9rem;
      background: var(--accent);
    }

    .label {
      font: 1.2rem var(--mono);
      letter-spacing: 0.2rem;
      writing-mode: vertical-rl;
    }

    .progress {
      font: 1rem var(--mono);
    }
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    padding: 1.2rem;
  }

  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;

    .heading,
    .actions {
      display: flex;
      align-items: center;
      gap: 0.8rem;
    }

    .title {
      color: var(--text-strong);
      font: 1.3rem var(--mono);
    }

    .progress {
      color: var(--muted);
      font: 1.1rem var(--mono);
    }

    button {
      padding: 0.3rem 0.5rem;
      border: 0;
      border-radius: 0.4rem;
      background: transparent;
      color: var(--muted);
      font: 1rem var(--mono);
      cursor: pointer;

      &:hover,
      &:focus-visible {
        background: var(--panel-2);
        color: var(--text);
      }
    }
  }

  .history {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    padding: 0.4rem;
    border: 0.1rem solid var(--line);
    border-radius: 0.6rem;

    button {
      padding: 0.5rem;
      border: 0;
      border-radius: 0.4rem;
      background: transparent;
      color: var(--muted);
      font: 1rem var(--mono);
      text-align: left;
      cursor: pointer;

      &:hover,
      &.selected {
        background: var(--panel-2);
        color: var(--text);
      }
    }
  }

  .items {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin: 0;
    padding: 0;
    list-style: none;

    li {
      border-radius: 0.5rem;

      &:has(details[open]) {
        background: var(--panel-2);
      }

      summary {
        display: flex;
        align-items: baseline;
        gap: 0.8rem;
        padding: 0.6rem;
        color: var(--dim);
        cursor: pointer;
        list-style: none;

        &::-webkit-details-marker {
          display: none;
        }
      }

      .mark {
        flex: none;
        width: 0.6rem;
        height: 0.6rem;
        border-radius: 99.9rem;
        box-shadow: inset 0 0 0 0.1rem var(--dim);
      }

      .name {
        flex: 1;
        min-width: 0;
        font: 1.2rem/1.5 var(--mono);
        white-space: pre-wrap;
        word-break: break-word;
      }

      .status {
        flex: none;
        font: 1rem var(--mono);
      }

      &.running {
        .name { color: var(--text); }
        .mark { background: var(--accent); box-shadow: none; }
      }

      &.paused {
        .name, .status { color: var(--warn); }
        .mark { background: var(--warn); box-shadow: none; }
      }

      &.done {
        .name { color: var(--muted); }
        .mark { background: var(--ok); box-shadow: none; }
      }

      &.failed {
        .name, .status { color: var(--fail); }
        .mark { background: var(--fail); box-shadow: none; }
      }

      .item-body {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0 0.8rem 0.8rem 2rem;

        p {
          margin: 0;
          white-space: pre-wrap;
          word-break: break-word;
        }

        .goal {
          color: var(--text);
          font: 1.1rem/1.7 var(--mono);
        }

        .detail,
        .reason {
          color: var(--muted);
          font: 1rem/1.6 var(--mono);
        }

        .reason {
          color: var(--fail);
        }
      }
    }
  }

  .revisions {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding-top: 0.8rem;
    border-top: 0.1rem solid var(--line);

    h3 {
      margin: 0;
      color: var(--text-strong);
      font: 1.2rem var(--mono);
    }

    details {
      border-radius: 0.5rem;
      background: var(--panel-2);
    }

    summary {
      padding: 0.6rem 0.8rem;
      color: var(--muted);
      font: 1rem var(--mono);
      cursor: pointer;
    }

    .revision-body {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      padding: 0 0.8rem 0.8rem;

      p {
        margin: 0;
        color: var(--muted);
        font: 1rem/1.6 var(--mono);
        white-space: pre-wrap;
        word-break: break-word;
      }

      .revision-reason {
        color: var(--text);
      }

      .invalidated {
        color: var(--warn);
      }
    }
  }

  .abort {
    margin: 0;
    color: var(--fail);
    font: 1rem/1.6 var(--mono);
  }
}
</style>
