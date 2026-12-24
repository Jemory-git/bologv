<script setup lang="ts">
  /**
   * 对话视图：自包含发送逻辑，状态从 Pinia store 读。
   *
   * - 历史 entries：useChatStore()
   * - busy：前端请求在途标记 + useRunStore() 的服务端运行态（刷新后由历史接口恢复）
   * - 选中模型：useModelsStore()，仅用于前端可读性与前置提示；
   *   实际主模型由服务端读取「模型偏好」中的语言默认模型
   * - 发消息：tuple 返回无 try/catch
   *   （bridge.onSessionEvent 推送会把本轮 events 统一填进 store，这里不关心返回值）
   */
  import { computed, ref } from 'vue'
  import Header from '@ui/components/conversation/Header.vue'
  import Input from '@ui/components/conversation/Input.vue'
  import Body from '@ui/components/conversation/body/Body.vue'
  import { abortChat, chat as httpChat } from '@ui/http/chat.ts'
  import { createSession } from '@ui/http/sessions.ts'
  import { useAgentsStore } from '@ui/stores/agents.ts'
  import { useChatStore } from '@ui/stores/chat.ts'
  import { useModelsStore } from '@ui/stores/models.ts'
  import { useRunStore } from '@ui/stores/run.ts'
  import { useStatusStore } from '@ui/stores/status.ts'

  //states
  const agents = useAgentsStore()
  const chat = useChatStore()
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
    chat.isRequesting(chat.currentSessionId) || run.isRunning(chat.currentSessionId))

  //methods
  /** 发送失败：记录错误，并把输入框里刚清掉的草稿放回去，避免用户重打一遍。 */
  function failSend(message: string): void {
    chat.appendError(message)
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
    let sessionId = chat.currentSessionId
    chat.setRequesting(sessionId, true)

    // 草稿态（新建后尚未发送）：首条消息发出前才真正创建会话，并绑定选定的 agent。
    if (sessionId === null) {
      const agentId = chat.draftAgentId ?? agents.defaultAgent?.id
      if (agentId === undefined) {
        failSend('没有可用的 agent')
        chat.setRequesting(null, false)
        return
      }
      const [, created] = await createSession(agentId, chat.draftProjectId ?? undefined)
      if (created.code !== 0) {
        failSend(`创建会话失败：${created.msg || 'unknown error'}`)
        chat.setRequesting(null, false)
        return
      }
      const data = created.data
      if (data === undefined) {
        failSend('创建会话失败：响应缺少会话信息')
        chat.setRequesting(null, false)
        return
      }
      sessionId = data.id
      chat.setRequesting(null, false)
      chat.openSession(data.id, data.originAgentId)
      chat.setRequesting(sessionId, true)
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

    chat.setRequesting(sessionId, false)
  }

  /** 停止本轮：只发取消请求，运行态由后端收尾后的 idle 快照解除。 */
  function stop(): void {
    const id = chat.currentSessionId
    if (id === null) return
    void abortChat(id)
  }
</script>

<template>
  <section class="chat-view">
    <!-- <Header title="当前会话" :model="models.selectedModelLabel ?? '未配置模型'" /> -->

    <Body :entries="chat.entries" :busy="busy" :session-id="chat.currentSessionId" @suggest="send($event)" />
    <Input ref="inputRef" :busy="busy" @send="send($event)" @stop="stop" />
  </section>
</template>

<style scoped lang="scss">
.chat-view {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 0;
  height: 100%;
}
</style>
