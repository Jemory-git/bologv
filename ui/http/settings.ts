import { http } from './fetch.ts'
import type {
  ModelPreferencesPutRequest,
  ModelPreferencesPutResponse,
  ModelPreferencesResponse,
  ModelsPutRequest,
  ModelsPutResponse,
  ModelsResponse,
  SandboxInstallResponse,
  SandboxSettingsPutRequest,
  SandboxSettingsPutResponse,
  SandboxSettingsResponse,
} from '../../shared/contracts/dto.ts'

export function getVendors() {
  return http.get<ModelsResponse>('/api/models')
}

export function setVendors(body: ModelsPutRequest) {
  return http.put<ModelsPutResponse>('/api/models', body)
}

export function getModelPreferences() {
  return http.get<ModelPreferencesResponse>('/api/models/preferences')
}

export function setModelPreferences(body: ModelPreferencesPutRequest) {
  return http.put<ModelPreferencesPutResponse>('/api/models/preferences', body)
}

/** 沙箱设置现值 + 当前保护状态快照。 */
export function getSandboxSettings() {
  return http.get<SandboxSettingsResponse>('/api/settings/sandbox')
}

/** 局部更新；档位切换在服务端异步生效，保护状态经 sandbox/status 事件回流。 */
export function setSandboxSettings(body: SandboxSettingsPutRequest) {
  return http.put<SandboxSettingsPutResponse>('/api/settings/sandbox', body)
}

/** Windows 组件安装：异步发起（一次 UAC），结果经 sandbox/status 回流后重拉设置。 */
export function installSandbox() {
  return http.post<SandboxInstallResponse>('/api/settings/sandbox/install')
}
