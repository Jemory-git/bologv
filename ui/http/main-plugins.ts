import { http } from './fetch.ts'
import type {
  MainPluginPutRequest,
  MainPluginPutResponse,
  MainPluginsResponse,
} from '../../shared/contracts/dto.ts'

/** GET /api/main-plugins：主进程插件清单与当前状态。 */
export function getMainPlugins() {
  return http.get<MainPluginsResponse>('/api/main-plugins')
}

/** PUT /api/main-plugins/:id：切换启用；启停失败随 plugin.error 返回，不抛业务错。 */
export function setMainPluginEnabled(id: string, enabled: boolean) {
  const body: MainPluginPutRequest = { enabled }
  return http.put<MainPluginPutResponse>(`/api/main-plugins/${encodeURIComponent(id)}`, body)
}
