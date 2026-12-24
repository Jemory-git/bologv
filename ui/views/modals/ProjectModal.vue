<script setup lang="ts">
  /**
   * 新建项目：填写名称 + 选择工作目录，提交后由 projects store 创建并刷新列表。
   *
   * 目录选择走 IPC（系统目录框），创建走 HTTP（projects 接口），
   * 与「IPC 只做 Electron 能力、HTTP 只做业务数据」的整体约定一致。
   */
  import { computed, ref } from 'vue'
  import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
  import { useService } from '@ui/composables/ctx-service.ts'
  import { useProjectsStore } from '@ui/stores/projects.ts'
  import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'

  const emit = defineEmits<{
    (e: 'close'): void
    /** 创建成功：带上新项目 id，由父组件决定后续（关闭弹窗、锚定草稿会话等）。 */
    (e: 'created', projectId: string): void
  }>()

  // states
  const bridge = useService<BridgeService>(BRIDGE_SERVICE)
  const projects = useProjectsStore()
  const name = ref('')
  const dir = ref('')
  const creating = ref(false)
  const error = ref<string | null>(null)

  // computed
  const canCreate = computed(() => name.value.trim() !== '' && dir.value.trim() !== '' && !creating.value)

  // methods
  async function pick(): Promise<void> {
    error.value = null
    const picked = await bridge.pickDirectory('选择项目目录')
    if (picked !== null) dir.value = picked
  }

  async function submit(): Promise<void> {
    if (!canCreate.value) return
    creating.value = true
    error.value = null
    const created = await projects.create(name.value.trim(), dir.value.trim())
    creating.value = false
    if (created === null) {
      error.value = projects.error || '创建失败'
      return
    }
    emit('created', created.id)
  }
</script>

<template>
  <div class="project-modal">
    <div class="field">
      <label class="label" for="project-name">项目名称</label>
      <input id="project-name" v-model="name" class="input" type="text" maxlength="40" placeholder="例如：博客重构"
        :disabled="creating" @keydown.enter.prevent="submit" />
    </div>

    <div class="field">
      <label class="label" for="project-dir">工作目录</label>
      <div class="dir-row">
        <input id="project-dir" v-model="dir" class="input" type="text" spellcheck="false"
          placeholder="选择或输入绝对路径" :disabled="creating" />
        <button type="button" class="btn btn-ghost" :disabled="creating" @click="pick">选择目录</button>
      </div>
      <p class="hint">该目录将作为此项目下所有会话的文件沙箱根、shell 执行目录与模型可见工作目录。</p>
    </div>

    <footer class="form-actions">
      <p v-if="error" class="form-error">{{ error }}</p>
      <span class="spacer" />
      <button type="button" class="btn btn-ghost" :disabled="creating" @click="emit('close')">取消</button>
      <button type="button" class="btn btn-primary" :disabled="!canCreate" @click="submit">
        {{ creating ? '创建中…' : '创建' }}
      </button>
    </footer>
  </div>
</template>

<style scoped lang="scss">
.project-modal {
  display: flex;
  flex-direction: column;
  gap: 1.6rem;

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;

    .label {
      font-size: 1.2rem;
      color: var(--muted);
    }

    .dir-row {
      display: flex;
      gap: 0.8rem;
    }

    .input {
      flex: 1;
      min-width: 0;
      padding: 0.6rem 0.9rem;
      border: 0.1rem solid var(--line);
      border-radius: 0.5rem;
      background: var(--panel-2);
      color: var(--text);
      font-size: 1.3rem;
      box-sizing: border-box;

      &::placeholder {
        color: var(--muted);
      }

      &:focus {
        outline: none;
        border-color: var(--accent);
        box-shadow: 0 0 0 0.2rem var(--accent-soft);
      }
    }

    .hint {
      margin: 0;
      font-size: 1.2rem;
      line-height: 1.6;
      color: var(--muted);
    }
  }

  .form-actions {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding-top: 1.2rem;
    border-top: 0.1rem solid var(--line);

    .form-error {
      margin: 0;
      font-size: 1.2rem;
      color: var(--fail);
    }

    .spacer {
      flex: 1;
    }
  }

  .btn {
    padding: 0.6rem 1.4rem;
    border: none;
    border-radius: 0.5rem;
    font-size: 1.3rem;
    cursor: pointer;
    flex-shrink: 0;

    &:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    &.btn-ghost {
      background: transparent;
      color: var(--muted);

      &:hover:not(:disabled) {
        background: var(--panel-2);
        color: var(--text);
      }
    }

    &.btn-primary {
      background: var(--accent);
      color: #fff;

      &:hover:not(:disabled) {
        filter: brightness(1.1);
      }
    }
  }
}
</style>
