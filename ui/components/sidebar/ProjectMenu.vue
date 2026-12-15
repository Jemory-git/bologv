<script setup lang="ts">
  /**
   * 项目操作菜单：定位到「⋯」按钮位置，提供打开目录 / 重命名 / 删除。
   *
   * - 项目下有会话运行中时删除项禁用并就地说明原因（级联删除会被服务端拒绝）
   * - 删除需二次确认：第一次点击只切换文案，第二次才真正删除
   * - 点击菜单外 / Escape 关闭（父组件收 close）
   * - 位置在视口边缘自动收进，避免溢出
   */
  import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

  const props = defineProps<{ x: number; y: number; deleteDisabled: boolean }>()
  const emit = defineEmits<{
    (e: 'open-dir'): void
    (e: 'rename'): void
    (e: 'delete'): void
    (e: 'close'): void
  }>()

  // states
  const menuRef = ref<HTMLElement | null>(null)
  /** 删除需要二次确认：第一次点击只切换文案，第二次才真正删除。 */
  const confirming = ref(false)
  const style = computed(() => ({
    left: `${Math.min(props.x, window.innerWidth - 180)}px`,
    top: `${Math.min(props.y, window.innerHeight - 72)}px`,
  }))

  // methods
  function onDelete(): void {
    if (!confirming.value) {
      confirming.value = true
      return
    }
    emit('delete')
    emit('close')
  }
  function onPointerDown(event: PointerEvent): void {
    const target = event.target as HTMLElement
    if (menuRef.value !== null && menuRef.value.contains(target)) return
    // 触发按钮自己负责开关：pointerdown 若先关闭，紧随的 click 会再次打开
    if (target.closest('[data-project-menu-trigger]') !== null) return
    emit('close')
  }
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') emit('close')
  }

  // hooks
  onMounted(() => {
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('keydown', onKeyDown)
  })
</script>

<template>
  <Teleport to="body">
    <div ref="menuRef" class="project-menu" :style="style" role="menu">
      <button type="button" role="menuitem" @click="emit('open-dir'); emit('close')">打开目录</button>
      <button type="button" role="menuitem" @click="emit('rename'); emit('close')">重命名</button>
      <button type="button" class="danger" role="menuitem" :disabled="deleteDisabled" @click="onDelete">
        {{ deleteDisabled ? '会话运行中，无法删除' : confirming ? '确认删除？' : '删除项目' }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.project-menu {
  position: fixed;
  z-index: 200;
  min-width: 16rem;
  padding: 0.4rem;
  border: 0.1rem solid var(--line);
  border-radius: 0.8rem;
  background: var(--panel);
  box-shadow: 0 1.2rem 3rem rgb(0 0 0 / 35%);

  button {
    width: 100%;
    padding: 0.7rem 1rem;
    border: 0;
    border-radius: 0.6rem;
    background: transparent;
    color: var(--text);
    font-size: 1.2rem;
    text-align: left;
    cursor: pointer;

    &:hover {
      background: var(--panel-2);
    }

    &.danger {
      color: var(--fail);

      &:hover {
        background: rgb(240 115 106 / 12%);
      }

      &:disabled {
        color: var(--dim);
        cursor: default;

        &:hover {
          background: transparent;
        }
      }
    }
  }
}
</style>
