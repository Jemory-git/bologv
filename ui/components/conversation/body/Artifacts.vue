<script setup lang="ts">
/**
 * 本轮产出：这一轮跑下来留在磁盘上的独立文件（图片、文本、音视频…）。
 *
 * 设计要点：
 *   - 产出是交付物，紧跟该轮回复之后、默认可见，不埋进「运行过程」折叠组；
 *   - 图片直接给缩略图：上游 URL 优先（省去本地读取），失效后回退持久化路径；
 *     两者都失败时显示占位，不继续发起无效预览；
 *   - 其他类型给文件卡片，图标复用参考文件映射，预览复用已有预览窗口，不另造查看链路；
 *   - 预览链路只认图片与文本类文档，其余类型只展示、不给打开入口，避免开出错误页。
 */
import { ref } from 'vue'
import Image from '@ui/components/Image.vue'
import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
import { useService } from '@ui/use'
import { referenceIcon } from '../reference/reference-icon.ts'
import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'
import type { ToolArtifact } from '@pkg/tools/types.ts'

//states
defineProps<{ files: readonly ToolArtifact[] }>()
const bridge = useService<BridgeService>(BRIDGE_SERVICE)
/** 两个来源都加载失败的图片路径，只用于关闭预览入口。 */
const broken = ref<Set<string>>(new Set())

//methods
/** 预览窗口与内容接口只支持图片和文本类文档；其余类型不给打开入口。 */
function isPreviewable(file: ToolArtifact): boolean {
  return file.kind === 'image' || file.kind === 'doc'
}

function onImageInvalid(file: ToolArtifact): void {
  broken.value = new Set(broken.value).add(file.path)
}

/** 图片标注尺寸，其他类型标注文件大小。 */
function captionOf(file: ToolArtifact): string {
  if (file.kind === 'image' && file.width !== undefined && file.height !== undefined) {
    return `${file.width}×${file.height}`
  }
  return formatSize(file.size)
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** 只把预览真正需要的最小元信息交给主进程，不把上游临时地址带过 IPC。 */
function onOpen(file: ToolArtifact): void {
  if (!isPreviewable(file) || broken.value.has(file.path)) return
  void bridge.previewReference({
    path: file.path,
    kind: file.kind,
    name: file.name,
    mime: file.mime,
    size: file.size,
  })
}

/** 打开图片所在目录：主进程只做文件定位，不读取内容。 */
function onReveal(path: string): void {
  void bridge.revealPath(path)
}
</script>

<template>
  <section class="artifacts">
    <!-- <span class="label">产出</span> -->
    <div class="items">
      <figure v-for="file in files" :key="file.path" class="artifact">
        <template v-if="file.kind === 'image'">
          <div class="thumb" :class="{ broken: broken.has(file.path) }" role="button" tabindex="0"
            :aria-label="`预览 ${file.name}`" :aria-disabled="broken.has(file.path)" @click="onOpen(file)"
            @keydown.enter.prevent="onOpen(file)" @keydown.space.prevent="onOpen(file)">
            <Image :url="file.url" :path="file.path" :alt="file.name" @invalid="onImageInvalid(file)"
              @reveal="onReveal(file.path)" />
          </div>
        </template>
        <button v-else-if="isPreviewable(file)" type="button" class="file" :title="file.path" @click="onOpen(file)">
          <component :is="referenceIcon(file.name, file.kind)" class="icon" aria-hidden="true" />
          <span class="name">{{ file.name }}</span>
        </button>
        <div v-else class="file static" :title="file.path">
          <component :is="referenceIcon(file.name, file.kind)" class="icon" aria-hidden="true" />
          <span class="name">{{ file.name }}</span>
        </div>
        <figcaption class="cap">{{ captionOf(file) }}</figcaption>
      </figure>
    </div>
  </section>
</template>

<style scoped lang="scss">
.artifacts {
  display: flex;
  align-self: flex-start;
  flex-direction: column;
  gap: 0.6rem;
  max-width: min(86%, 64rem);
  // 与消息气泡内容左对齐（头像 2.4rem + 间隙 0.8rem）。
  margin-left: 3.2rem;

  .label {
    color: var(--muted);
    font: 1.1rem var(--mono);
  }

  .items {
    display: flex;
    flex-wrap: wrap;
    gap: 0.8rem;
  }
}

.artifact {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  margin: 0;

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cap {
    color: var(--muted);
    font: 0.95rem var(--mono);
  }
}

.thumb {
  width: 18rem;
  padding: 0;
  border: none;
  background: transparent;
  cursor: zoom-in;

  :deep(.image) {
    display: block;
    width: 100%;
    height: auto;
    max-height: 20rem;
    object-fit: contain;
    border: 0.1rem solid var(--line);
    border-radius: 0.8rem;
    background: var(--panel-2);
    transition: transform 0.14s ease;
  }

  &:hover :deep(.image) {
    transform: scale(1.02);
  }

  &.broken {
    cursor: default;

    &:hover :deep(.image) {
      transform: none;
    }
  }
}

.file {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.7rem 1rem;
  border: 0.1rem solid var(--line);
  border-radius: 0.8rem;
  background: var(--panel);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s,
    background 0.14s;

  &:hover {
    border-color: var(--accent-line);
    background: color-mix(in srgb, var(--accent) 6%, var(--panel));
  }

  &.static {
    color: var(--muted);
    cursor: default;

    .icon {
      color: var(--muted);
    }

    &:hover {
      border-color: var(--line);
      background: var(--panel);
    }
  }

  .icon {
    flex: none;
    width: 1.8rem;
    height: 1.8rem;
    color: var(--accent);
  }

  .name {
    max-width: 22rem;
    font-size: 1.1rem;
  }
}
</style>
