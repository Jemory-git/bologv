<script setup lang="ts">
  /**
   * 对话视图：自包含发送逻辑，状态从 Pinia store 读。
   *
   * - 历史 entries：useConversationStore()
   * - busy：前端请求在途标记 + useRunStore() 的服务端运行态（刷新后由历史接口恢复）
   * - 选中模型：useModelsStore()，仅用于前端可读性与前置提示；
   *   实际主模型由服务端读取「模型偏好」中的语言默认模型
   * - 发消息：tuple 返回无 try/catch
   *   （bridge.onSessionEvent 推送会把本轮 events 统一填进 store，这里不关心返回值）
   */
  import { computed, ref } from 'vue'
  import Header from '@ui/components/conversation/Header.vue'
  import Input from '@ui/components/conversation/Input.vue'
  import PlanPanel from '@ui/components/conversation/PlanPanel.vue'
  import Body from '@ui/components/conversation/body/Body.vue'
  import { abortChat, chat as httpChat, resumeChat } from '@ui/http/chat.ts'
  import { createSession } from '@ui/http/sessions.ts'
  import { useAgentsStore } from '@ui/stores/agents.ts'
  import { useConversationStore } from '@ui/stores/conversation.ts'
  import { useModelsStore } from '@ui/stores/models.ts'
  import { useRunStore } from '@ui/stores/run.ts'
  import { useStatusStore } from '@ui/stores/status.ts'

  //states
  const agents = useAgentsStore()
  const conversation = useConversationStore()
  const models = useModelsStore()
  const run = useRunStore()
  const status = useStatusStore()
  const inputRef = ref<InstanceType<typeof Input> | null>(null)

  //computed
  /**
   * busy = 当前会话的前端请求在途 + 服务端运行态。
   * 请求标记按会话隔离，后台会话在跑不影响当前会话；刷新后前端标记丢失，
   * 由历史接口恢复的运行态接管；本轮结束（idle 快照）时自动解除。
   */
  const busy = computed(() =>
    conversation.isRequesting(conversation.currentSessionId) || run.isRunning(conversation.currentSessionId))
  /** 暂停是持久事实：刷新后仍可从最后一条 run/paused 恢复继续入口。 */
  const paused = computed(() => {
    if (busy.value) return false
    for (let index = conversation.entries.length - 1; index >= 0; index -= 1) {
      const entry = conversation.entries[index]
      if (entry?.kind === 'event') return entry.event.type === 'run/paused'
    }
    return false
  })

  //methods
  /** 发送失败：记录错误，并把输入框里刚清掉的草稿放回去，避免用户重打一遍。 */
  function failSend(message: string): void {
    conversation.appendError(message)
    inputRef.value?.restoreDraft()
  }

  /** 文本与参考文件至少一项；参考文件只传本地路径。 */
  async function send(payload: string | { text: string; referencePaths: string[] }): Promise<void> {
    const text = typeof payload === 'string' ? payload.trim() : payload.text.trim()
    const referencePaths = typeof payload === 'string' ? [] : payload.referencePaths
    if ((text === '' && referencePaths.length === 0) || busy.value) return

    if (models.selectedModelRef === null) {
      failSend('没有可用的语言模型，请先在「配置模型」中添加')
      return
    }

    // 请求在途标记按会话记录：草稿态用 null，创建会话后转到新会话 id 上。
    let sessionId = conversation.currentSessionId
    conversation.setRequesting(sessionId, true)

    // 草稿态（新建后尚未发送）：首条消息发出前才真正创建会话，并绑定选定的 agent。
    if (sessionId === null) {
      const agentId = conversation.draftAgentId ?? agents.defaultAgent?.id
      if (agentId === undefined) {
        failSend('没有可用的 agent')
        conversation.setRequesting(null, false)
        return
      }
      const [, created] = await createSession(agentId, conversation.draftProjectId ?? undefined)
      if (created.code !== 0) {
        failSend(`创建会话失败：${created.msg || 'unknown error'}`)
        conversation.setRequesting(null, false)
        return
      }
      const data = created.data
      if (data === undefined) {
        failSend('创建会话失败：响应缺少会话信息')
        conversation.setRequesting(null, false)
        return
      }
      sessionId = data.id
      conversation.setRequesting(null, false)
      conversation.openSession(data.id, data.originAgentId)
      conversation.setRequesting(sessionId, true)
    }

    const [, body] = await httpChat({ text, referencePaths, sessionId })

    if (body.code !== 0) {
      failSend(`请求失败：${body.msg || 'api error'}`)
      // envelope 里 errCode 500 来自 StorageError（会话持久化失败）：
      // 置位常驻告警，提醒用户保存已坏、重启会丢，先修复再继续。
      if (body.errCode === 500) status.setStorageError(body.msg || '会话保存失败')
    } else {
      status.clearStorageError()
      inputRef.value?.discardDraft()
    }

    conversation.setRequesting(sessionId, false)
  }

  /** 授权暂停任务继续；不附带用户文本，也不触碰输入框草稿。 */
  async function resume(): Promise<void> {
    const sessionId = conversation.currentSessionId
    if (sessionId === null || busy.value || !paused.value) return
    if (models.selectedModelRef === null) {
      conversation.appendError('没有可用的语言模型，请先在「配置模型」中添加')
      return
    }

    conversation.setRequesting(sessionId, true)
    const [, body] = await resumeChat(sessionId)
    if (body.code !== 0) {
      conversation.appendError(`恢复失败：${body.msg || 'api error'}`)
      if (body.errCode === 500) status.setStorageError(body.msg || '会话保存失败')
    } else {
      status.clearStorageError()
    }
    conversation.setRequesting(sessionId, false)
  }

  /** 停止本轮：只发取消请求，运行态由后端收尾后的 idle 快照解除。 */
  function stop(): void {
    const id = conversation.currentSessionId
    if (id === null) return
    void abortChat(id)
  }
</script>

<template>
  <section class="chat-view">
    <!-- <Header title="当前会话" :model="models.selectedModelLabel ?? '未配置模型'" /> -->

    <Body :entries="conversation.entries" :busy="busy" :session-id="conversation.currentSessionId" @suggest="send($event)" />
    <PlanPanel :entries="conversation.entries" :session-id="conversation.currentSessionId" />
    <Input
      ref="inputRef"
      :busy="busy"
      :paused="paused"
      @send="send($event)"
      @resume="resume"
      @stop="stop"
    />
  </section>
</template>

<style scoped lang="scss">
.chat-view {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 0;
  height: 100%;
}
</style>
