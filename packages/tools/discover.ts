/**
 * discover：静态清单 —— 列出所有可发现的 ToolFactory。
 *
 * 新增一个 tool = 在 impl/ 下加文件导出 ToolFactory + 这里 import 加一行。
 * 不需要理解 Cordis，不需要写 plugin；就写一个 (ctx) => Tool 工厂函数。
 * query_capabilities 也是普通工厂，与其他 tool 一视同仁。
 *
 * 目录约定：impl/ 只放 ToolFactory；工具共用的辅助实现放 support/（不从 index 导出），
 * ToolRunContext 的能力实现放 capabilities/。
 *
 * 文件能力按工作流排列：定位（find_files）→ 检索（grep_files）→ 读取（read_file）
 * → 写入（write_file / edit_file）。
 * 媒体能力按依赖排列：ensure_binary（ffmpeg 发现）→ video_* / pdf_*（消费）。
 */

import { browser } from './impl/browser.ts'
import { dispatchAgent } from './impl/dispatch.ts'
import { editFile } from './impl/edit-file.ts'
import { ensureBinary } from './impl/ensure-binary.ts'
import { executeCode } from './impl/execute-code.ts'
import { findFiles } from './impl/find-files.ts'
import { generateImage } from './impl/generate-image.ts'
import { understandImage } from './impl/understand-image.ts'
import { grepFiles } from './impl/grep-files.ts'
import { pdfCompose } from './impl/pdf-compose.ts'
import { queryCapabilities } from './impl/query-capabilities.ts'
import { loadSkill } from './impl/load-skill.ts'
import { createSkill } from './impl/create-skill.ts'
import { readFile } from './impl/read-file.ts'
import { shellExec } from './impl/shell-exec.ts'
import { getSystemInfo } from './impl/get-system-info.ts'
import { videoGenerate } from './impl/video-generate.ts'
import { videoTranscode } from './impl/video-transcode.ts'
import { writeFile } from './impl/write-file.ts'
import { webFetch } from './impl/web-fetch.ts'
import { webSearch } from './impl/web-search.ts'
import type { ToolFactory } from './types.ts'

export function discoverTools(): ToolFactory[] {
  return [
    queryCapabilities,
    loadSkill,
    createSkill,
    ensureBinary,
    getSystemInfo,
    findFiles,
    grepFiles,
    readFile,
    writeFile,
    editFile,
    shellExec,
    executeCode,
    dispatchAgent,
    webFetch,
    webSearch,
    browser,
    understandImage,
    generateImage,
    videoGenerate,
    videoTranscode,
    pdfCompose,
  ]
}
