<script setup lang="ts">
/**
 * 外置插件视图：userData/plugins 运行时发现，可启用 / 停用 / 重载 / 重新扫描。
 * 扫描结果、加载错误与目录问题都来自 registry，本组件只做展示与交互转发。
 */
import type { PluginRegistryService } from '@ui/plugins/core/plugin-registry.ts'
import type { UiPluginMeta } from '@ui/plugins/core/types.ts'
import { computed, ref } from 'vue'
import { PLUGIN_REGISTRY_SERVICE } from '@ui/plugins/core/plugin-registry.ts'
import { useService } from '@ui/composables/ctx-service.ts'
import Modal from '@ui/components/modal/Modal.vue'
import PluginRow from './PluginRow.vue'
import { usePluginActions } from './use-plugin-actions.ts'
import { toRowView } from './row-view.ts'

//states
const registry = useService<PluginRegistryService>(PLUGIN_REGISTRY_SERVICE)
const { busy, toggle, reload, trustAndEnable } = usePluginActions()
/** 等待信任确认的插件；非空即显示确认窗。 */
const confirming = ref<UiPluginMeta | null>(null)

const plugins = computed(() => registry.all.filter((meta) => meta.origin === 'external'))

//events
/**
 * 停用直接执行；启用只在「首次」或「版本变化」时确认信任（见 plugins/core/external.ts 信任模型）。
 * 已信任的同版本插件直接启用——日常启停与调试不应反复弹窗。
 */
function onToggle(meta: UiPluginMeta): void {
  if (registry.isEnabled(meta.id) || registry.isTrusted(meta.id)) void toggle(meta.id)
  else confirming.value = meta
}

function confirmEnable(): void {
  const meta = confirming.value
  confirming.value = null
  if (meta !== null) void trustAndEnable(meta)
}
</script>

<template>
  <div class="external">
    <div class="toolbar">
      <span class="toolbar-key">Dir</span>
      <code class="dir" :title="registry.externalDir">{{ registry.externalDir || '尚未确定' }}</code>
      <div class="toolbar-actions">
        <!-- 扫描失败没有具体插件归属，就近贴在触发它的按钮左侧 -->
        <span v-if="registry.scanError !== null" class="scan-error" :title="registry.scanError">
          {{ registry.scanError }}
        </span>
        <button type="button" class="rescan" :disabled="registry.scanning" @click="registry.rescan()">
          {{ registry.scanning ? '扫描中…' : '重新扫描' }}
        </button>
      </div>
    </div>

    <ul v-if="plugins.length > 0" class="plugin-list">
      <PluginRow v-for="meta in plugins" :key="meta.id" :view="toRowView(meta)"
        :enabled="registry.isEnabled(meta.id)" :busy="busy.has(meta.id)"
        :error="registry.errors.get(meta.id)" @toggle="onToggle(meta)" @reload="reload(meta.id)" />
    </ul>
    <p v-else class="empty">
      未发现外置插件。把包含 <code>manifest.json</code> 与 <code>main.js</code> 的目录放进上面的目录，再点「重新扫描」。
    </p>
  </div>

  <Modal v-if="confirming !== null" title="启用外置插件" width="46rem" @close="confirming = null">
    <div class="trust-confirm">
      <p class="trust-plugin">{{ confirming.label }} <code>{{ confirming.id }}</code></p>
      <p>
        外置插件是与应用<strong>同权限</strong>的受信代码：运行后可以访问 Electron 桥与全部本地接口，
        包括读取会话、修改配置。宿主提供的 host API 只是调用契约，并不是权限边界。
      </p>
      <p>请只启用你确认来源可信的插件。确认后同一版本不再询问，插件更新版本时会再次确认。</p>
      <div class="trust-actions">
        <button type="button" class="cancel" @click="confirming = null">取消</button>
        <button type="button" class="confirm" @click="confirmEnable">信任并启用</button>
      </div>
    </div>
  </Modal>
</template>

<style scoped lang="scss">
.external {
  display: flex;
  flex-direction: column;
  gap: 1.2rem;

  .toolbar {
    display: flex;
    align-items: center;
    gap: 1.2rem;

    .toolbar-key {
      color: var(--muted);
      font: 1rem var(--mono);
      letter-spacing: 0.14em;
      text-transform: uppercase;
    }

    .dir {
      min-width: 0;
      overflow: hidden;
      color: var(--text);
      font: 1.15rem var(--mono);
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rescan {
      flex-shrink: 0;
      padding: 0.3rem 0.9rem;
      border: 0.1rem solid var(--line);
      border-radius: 0.4rem;
      background: transparent;
      color: var(--muted);
      font: 1.1rem var(--mono);
      cursor: pointer;
      transition: color 0.15s, border-color 0.15s;

      &:hover:not(:disabled) {
        border-color: var(--accent-line);
        color: var(--accent);
      }

      &:disabled {
        opacity: 0.4;
        cursor: default;
      }
    }

    .toolbar-actions {
      display: flex;
      flex-shrink: 0;
      align-items: center;
      gap: 1.2rem;
      margin-left: auto;
      min-width: 0;
    }

    .scan-error {
      max-width: 40rem;
      overflow: hidden;
      color: var(--fail);
      font-size: 1.15rem;
      text-overflow: ellipsis;
      white-space: nowrap;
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

    code {
      padding: 0.1rem 0.4rem;
      border-radius: 0.3rem;
      background: var(--panel-2);
      color: var(--text);
      font-family: var(--mono);
      font-size: 1.1rem;
    }
  }
}

.trust-confirm {
  display: flex;
  flex-direction: column;
  gap: 1.2rem;
  color: var(--text);
  font-size: 1.3rem;
  line-height: 1.8;

  p {
    margin: 0;
  }

  .trust-plugin {
    color: var(--text-strong);
    font-weight: 600;

    code {
      margin-left: 0.6rem;
      color: var(--muted);
      font: 1.1rem var(--mono);
      font-weight: 400;
    }
  }

  strong {
    color: var(--text-strong);
  }

  .trust-actions {
    display: flex;
    justify-content: flex-end;
    gap: 1rem;
    margin-top: 0.4rem;

    button {
      padding: 0.5rem 1.4rem;
      border-radius: 0.4rem;
      font-size: 1.2rem;
      cursor: pointer;
      transition: border-color 0.15s, color 0.15s;
    }

    .cancel {
      border: 0.1rem solid var(--line);
      background: transparent;
      color: var(--muted);

      &:hover {
        color: var(--text);
      }
    }

    .confirm {
      border: 0.1rem solid var(--accent-line);
      background: var(--accent-soft);
      color: var(--accent);

      &:hover {
        border-color: var(--accent);
      }
    }
  }
}
</style>
