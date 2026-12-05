<script setup lang="ts">
/**
 * 主进程插件 Tab：清单与启停走 HTTP（/api/main-plugins），不经过 UI 插件 registry。
 * 状态由主进程注册表（子 ctx.state）派生，本组件只负责拉取、展示与切换。
 *
 * mainBusy 是模块级单例（见 main-busy.ts）：切换 Tab 卸载本组件后，进行中的启停仍保持禁用，避免重复请求；
 * 真正的串行保护在注册表（pending 集合），这里只给视觉反馈与顺手拦截。
 * 不持久化：重启后回到清单的 defaultEnabled，Tab 挂载时拉取即反映当前态。
 */
import type { MainPluginInfo, MainPluginStatus } from '../../../shared/contracts/dto.ts'
import type { PluginRowStatusTone, PluginRowView } from './row-view.ts'
import { onMounted, ref } from 'vue'
import { getMainPlugins, setMainPluginEnabled } from '@ui/http/main-plugins.ts'
import { mainBusy } from './main-busy.ts'
import PluginRow from './PluginRow.vue'

// states
const plugins = ref<MainPluginInfo[]>([])
const pageError = ref<string | null>(null)

const STATUS_TEXT: Record<MainPluginStatus, string> = {
  idle: '未启用',
  pending: '等待依赖',
  loading: '装配中',
  active: '运行中',
  failed: '失败',
  unloading: '停用中',
  disposed: '已停用',
}
const STATUS_TONE: Record<MainPluginStatus, PluginRowStatusTone | undefined> = {
  active: 'ok',
  pending: 'accent',
  loading: 'accent',
  unloading: 'accent',
  failed: 'fail',
  idle: undefined,
  disposed: undefined,
}

// methods
function toRow(info: MainPluginInfo): PluginRowView {
  const market = info.origin === 'market'
  return {
    id: info.id,
    label: info.label,
    ...(info.description === undefined ? {} : { description: info.description }),
    fixed: info.fixed,
    tags: [{ text: market ? '市场' : '内置', accent: market }],
    status: STATUS_TEXT[info.status],
    statusTone: STATUS_TONE[info.status],
  }
}

function replacePlugin(plugin: MainPluginInfo): void {
  const idx = plugins.value.findIndex((p) => p.id === plugin.id)
  if (idx === -1) plugins.value.push(plugin)
  else plugins.value[idx] = plugin
}

async function refresh(): Promise<void> {
  const [err, body] = await getMainPlugins()
  if (err !== null || body.code !== 0) {
    pageError.value = body.msg || '加载主进程插件失败'
    return
  }
  pageError.value = null
  plugins.value = body.data?.plugins ?? []
}

async function onToggle(info: MainPluginInfo): Promise<void> {
  if (mainBusy.has(info.id) || info.fixed) return
  mainBusy.add(info.id)
  try {
    const [err, body] = await setMainPluginEnabled(info.id, !info.enabled)
    if (err !== null || body.code !== 0) {
      pageError.value = body.msg || '操作失败，请稍后重试'
      void refresh()
      return
    }
    const updated = body.data?.plugin
    if (updated === undefined) {
      void refresh()
      return
    }
    replacePlugin(updated)
  } finally {
    mainBusy.delete(info.id)
  }
}

// hooks
onMounted(() => {
  void refresh()
})
</script>

<template>
  <div class="main">
    <div v-if="pageError !== null" class="page-alert">
      <span class="alert-text">{{ pageError }}</span>
      <button type="button" class="alert-close" @click="pageError = null">关闭</button>
    </div>

    <ul v-if="plugins.length > 0" class="plugin-list">
      <PluginRow
        v-for="info in plugins"
        :key="info.id"
        :view="toRow(info)"
        :enabled="info.enabled"
        :busy="mainBusy.has(info.id)"
        :error="info.error"
        @toggle="onToggle(info)"
      />
    </ul>
    <p v-else class="empty">暂无主进程插件。</p>
  </div>
</template>

<style scoped lang="scss">
.main {
  display: flex;
  flex-direction: column;
  gap: 1.2rem;

  .page-alert {
    display: flex;
    align-items: flex-start;
    gap: 1.6rem;
    padding: 1rem 1.4rem;
    border-left: 0.2rem solid var(--fail);
    border-radius: 0.4rem;
    background: var(--panel);

    .alert-text {
      flex: 1;
      color: var(--fail);
      font-size: 1.2rem;
      line-height: 1.7;
    }

    .alert-close {
      flex-shrink: 0;
      padding: 0.2rem 0.8rem;
      border: 0.1rem solid var(--line);
      border-radius: 0.4rem;
      background: transparent;
      color: var(--muted);
      font-size: 1.1rem;
      cursor: pointer;
      transition: color 0.15s, border-color 0.15s;

      &:hover {
        border-color: var(--accent-line);
        color: var(--accent);
      }
    }
  }

  .plugin-list {
    margin: 0;
    padding: 0;
    border: 0.1rem solid var(--line);
    border-radius: 0.6rem;
    background: var(--panel);
    list-style: none;
    overflow: hidden;
  }

  .empty {
    margin: 0;
    padding: 2rem 1.8rem;
    border: 0.1rem dashed var(--line);
    border-radius: 0.6rem;
    color: var(--muted);
    font-size: 1.2rem;
    line-height: 1.8;
  }
}
</style>
