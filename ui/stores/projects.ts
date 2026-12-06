/**
 * 项目列表 UI 状态与动作：每个项目绑定一个工作目录，会话归属于项目。
 *
 * 组件不直接发请求：列表加载、创建、重命名、删除都收敛在这里。
 * 删除项目是级联的：后端会把其下会话一并删除，响应返回 removedSessionIds，
 * 调用方据此刷新会话列表。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { createProject, deleteProject, getProjects, renameProject } from '@ui/http'
import type { ProjectInfo } from '../../shared/contracts/dto.ts'

export const useProjectsStore = defineStore('projects', () => {
  //states
  const items = ref<ProjectInfo[]>([])
  const loading = ref(false)
  /** 最近一次项目操作的错误文案；成功后清空。 */
  const error = ref<string | null>(null)

  //methods
  async function load(): Promise<void> {
    loading.value = true
    const [, body] = await getProjects()
    loading.value = false
    if (body.code !== 0) {
      error.value = `项目列表获取失败：${body.msg || 'api error'}`
      return
    }
    error.value = null
    items.value = body.data ?? []
  }

  /** 新建项目：成功后刷新列表并返回新项目，供 UI 选中/展开。 */
  async function create(name: string, path: string): Promise<ProjectInfo | null> {
    const [, body] = await createProject(name, path)
    if (body.code !== 0) {
      error.value = `创建项目失败：${body.msg || 'api error'}`
      return null
    }
    error.value = null
    await load()
    return body.data?.project ?? null
  }

  async function rename(id: string, name: string): Promise<void> {
    const [, body] = await renameProject(id, name)
    if (body.code !== 0) {
      error.value = `重命名失败：${body.msg || 'api error'}`
      return
    }
    error.value = null
    await load()
  }

  /**
   * 删除项目：其下会话由后端一并删除（级联）。返回被删除的会话 id 列表，
   * 调用方据此刷新会话列表并处理「当前会话已被删除」的回退。
   */
  async function remove(id: string): Promise<string[]> {
    const [, body] = await deleteProject(id)
    if (body.code !== 0) {
      error.value = `删除失败：${body.msg || 'api error'}`
      return []
    }
    error.value = null
    await load()
    return body.data?.removedSessionIds ?? []
  }

  return { items, loading, error, load, create, rename, remove }
})
