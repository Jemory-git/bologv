/**
 * Vite 配置：仅作为 ui/ 的开发服务器和生产构建工具。
 * Electron 主进程仍由 esbuild 构建（见 scripts/build-electron.ts）。
 *
 * resolve.alias 与 tsconfig.base.json 的 paths 保持同步。
 */

import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import Icons from 'unplugin-icons/vite'
import { defineConfig, loadEnv } from 'vite'

const project = fileURLToPath(new URL('.', import.meta.url))

/**
 * 与 tsconfig.base.json 的 paths 对齐。
 * packages 统一用 @pkg/xxx 前缀。
 */
const alias: Record<string, string> = {
  '@ui': fileURLToPath(new URL('./ui', import.meta.url)),
  '@pkg/cordis': fileURLToPath(new URL('./packages/cordis/index.ts', import.meta.url)),
  '@pkg/errors': fileURLToPath(new URL('./packages/errors/index.ts', import.meta.url)),
  '@pkg/main-plugins': fileURLToPath(new URL('./packages/main-plugins/index.ts', import.meta.url)),
  // log 的子模块别名：types.ts 仅纯类型，运行时代码（node:fs）不得进 UI bundle
  '@pkg/log/types.ts': fileURLToPath(new URL('./packages/log/types.ts', import.meta.url)),
  '@pkg/log': fileURLToPath(new URL('./packages/log/index.ts', import.meta.url)),
  // 子模块别名放在包别名之前，避免前缀匹配抢先（types.ts 仅供纯类型导入，运行时被擦除）
  '@pkg/session/plan.ts': fileURLToPath(new URL('./packages/session/plan.ts', import.meta.url)),
  '@pkg/session/types.ts': fileURLToPath(new URL('./packages/session/types.ts', import.meta.url)),
  '@pkg/session/references.ts': fileURLToPath(new URL('./packages/session/references.ts', import.meta.url)),
  '@pkg/session': fileURLToPath(new URL('./packages/session/index.ts', import.meta.url)),
  // 项目包只有类型与常量；UI 经 shared/contracts 直接取默认项目的 id / 名称
  '@pkg/projects/types.ts': fileURLToPath(new URL('./packages/projects/types.ts', import.meta.url)),
  '@pkg/projects': fileURLToPath(new URL('./packages/projects/index.ts', import.meta.url)),
  // models 子模块别名按最具体在前排列，避免前缀匹配抢先
  '@pkg/models/language/types.ts': fileURLToPath(new URL('./packages/models/language/types.ts', import.meta.url)),
  '@pkg/models/language': fileURLToPath(new URL('./packages/models/language/plugin.ts', import.meta.url)),
  '@pkg/models/image/types.ts': fileURLToPath(new URL('./packages/models/image/types.ts', import.meta.url)),
  '@pkg/models/image': fileURLToPath(new URL('./packages/models/image/plugin.ts', import.meta.url)),
  '@pkg/models/resolve.ts': fileURLToPath(new URL('./packages/models/resolve.ts', import.meta.url)),
  '@pkg/models': fileURLToPath(new URL('./packages/models/index.ts', import.meta.url)),
  '@pkg/http': fileURLToPath(new URL('./packages/http/index.ts', import.meta.url)),
  '@pkg/loop': fileURLToPath(new URL('./packages/loop/index.ts', import.meta.url)),
  '@pkg/tools/types.ts': fileURLToPath(new URL('./packages/tools/types.ts', import.meta.url)),
  '@pkg/tools': fileURLToPath(new URL('./packages/tools/index.ts', import.meta.url)),
  // sandbox 只暴露 types.ts（类型+预置域名常量，无 Node 运行时依赖）；provider/plugin 不得进 UI bundle
  '@pkg/sandbox/types.ts': fileURLToPath(new URL('./packages/sandbox/types.ts', import.meta.url)),
  '@pkg/agents': fileURLToPath(new URL('./packages/agents/index.ts', import.meta.url)),
}

export default defineConfig(({ mode }) => {
  // 读 BLG_API_PORT，不传前缀 → 加载 .env.{mode} 里所有变量
  // 开发代理需要固定目标端口，未配置直接失败，不用默认值
  const env = loadEnv(mode, process.cwd(), '')
  const apiPort = Number(env.BLG_API_PORT)
  if (!apiPort) {
    throw new Error('BLG_API_PORT is not set in .env.development (Vite proxy needs a fixed target)')
  }

  return {
    root: 'ui',
    plugins: [
      vue(),
      Icons({ autoInstall: true }),
    ],
    resolve: {
      alias,
      dedupe: ['vue'],
    },
    server: {
      port: 5173,
      strictPort: false,
      fs: { allow: [project] },
      proxy: {
        // 开发时 @ui/http 的 fetch 指向 location.origin → Vite → Koa
        '/api': {
          target: `http://127.0.0.1:${apiPort}`,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: '../dist/ui',
      emptyOutDir: true,
      // 主应用与预览窗口是两个独立入口：预览不加载插件树，也不经过主入口的启动逻辑。
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./ui/index.html', import.meta.url)),
          preview: fileURLToPath(new URL('./ui/preview.html', import.meta.url)),
        },
      },
    },
  }
})
