/**
 * 搜索配置读写：search.json。
 *
 * 形状：{ provider, baseURL, apiKeyEnv }。密钥只存环境变量名，运行时 process.env[apiKeyEnv] 解析（同 models）。
 * 文件缺失 → 写入默认（deepseek / DEEPSEEK_API_KEY）；与聊天共用同一把 key，已配聊天即可搜索。
 * 与 models 一致：通用读取只负责 JSON 损坏恢复，配置形状错误必须暴露，不静默回退。
 */

import { join } from 'node:path'
import { isSearchProvider } from '@pkg/tools'
import { APP_PATHS } from '../paths.ts'
import { readJsonFile, writeJsonFile } from './json-file.ts'
import type { SearchConfig } from '@pkg/tools'

const SEARCH_FILE = join(APP_PATHS.settingsDir, 'search.json')

const DEFAULT: SearchConfig = { provider: 'deepseek', baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY' }

export async function loadSearchConfig(): Promise<SearchConfig> {
  const raw = await readJsonFile<unknown>(SEARCH_FILE, DEFAULT)
  return parseSearchConfig(raw)
}

export async function saveSearchConfig(config: SearchConfig): Promise<void> {
  await writeJsonFile(SEARCH_FILE, config)
}

/** 形状校验：provider 合法、baseURL 与 apiKeyEnv 非空字符串。读取与（将来的）PUT 边界共用。 */
export function parseSearchConfig(raw: unknown): SearchConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('search.json must be an object')
  }
  const v = raw as Record<string, unknown>
  if (!isSearchProvider(v.provider)) {
    throw new Error('search.json.provider is invalid')
  }
  if (typeof v.baseURL !== 'string' || v.baseURL.trim() === '') {
    throw new Error('search.json.baseURL must be a non-empty string')
  }
  if (typeof v.apiKeyEnv !== 'string' || v.apiKeyEnv.trim() === '') {
    throw new Error('search.json.apiKeyEnv must be a non-empty string')
  }
  return { provider: v.provider, baseURL: v.baseURL.trim(), apiKeyEnv: v.apiKeyEnv.trim() }
}
