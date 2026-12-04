/**
 * 会话实例工厂：内存事件数组 + 串行 flush 链。
 *
 * Session 不走 Cordis Service 通道——它按会话 id 产生多份实例，
 * 由 SessionManager 缓存和分发。每个实例内部维护独立的：
 *   events[]  事件事实源（load 时读取 + append 时追加）
 *   pending[] 待落盘队列
 *   queue     串行 flush 链（保证 seq 单调写入）
 *   nextSeq   会话内单调编号
 *
 * append 只改内存并标记待写；flush 才把积压事件交给存储。
 * 事件产生时会调用 onEvent 回调（通常是 SessionManager 传入的 ctx.emit），
 * 供 IPC broadcast 等订阅方实时消费。
 *
 * 轮次（turn）不在本层：它属于编排事实，由写入方随输入给出，本层只补会话身份。
 */

import type { SessionEvent, SessionInput, Session, SessionStore } from './types.ts'

export interface CreateSessionOptions {
  /** 会话 id；每条事件都会带上。 */
  sessionId: string
  /** 事件产生时的回调（通常是 (e) => ctx.emit('session/event', e)）。 */
  onEvent?: (event: SessionEvent) => void
}

/**
 * 生成一个绑定特定 store + sessionId 的 Session。
 * 启动时从 store.load() 恢复历史事件，保证重启后 seq 继续递增。
 */
export function createSession(
  store: SessionStore,
  { sessionId, onEvent }: CreateSessionOptions,
): Session {
  let events: SessionEvent[] = []
  let nextSeq = 1
  const pending: SessionEvent[] = []
  let queue: Promise<void> = Promise.resolve()

  const loading = store.load().then((loaded) => {
    events = loaded
    nextSeq = (loaded.at(-1)?.seq ?? 0) + 1
  })

  /** 把积压事件按批写盘；串行链保证 seq 单调。返回本次是否真的写入。 */
  const flushPending = (): Promise<boolean> => {
    // 没有积压：复用队尾并报告「未写入」，调用方据此避免发出虚假的落盘通知。
    if (pending.length === 0) return queue.then(() => false)
    const task = queue.then(async () => {
      while (pending.length > 0) {
        const n = pending.length
        const batch = pending.slice(0, n)
        await store.append(batch)
        pending.splice(0, n)
      }
      return true
    })
    queue = task.then(() => undefined, () => undefined)
    return task
  }

  const session: Session = {
    id: sessionId,

    append(input) {
      const event: SessionEvent = {
        ...input,
        sessionId,
        seq: nextSeq,
        ts: Date.now(),
      }
      nextSeq += 1
      events.push(event)
      pending.push(event)
      onEvent?.(event)
      return event
    },

    events() {
      return events
    },

    flush: flushPending,

    /**
     * 关闭实例：先落盘再释放 store。
     *
     * 「何时落盘」是策略（checkpoint），「关闭不能丢数据」是契约——两者分开，
     * 所以这里不依赖调用方先 flush 过。flush 失败也照样关闭，避免写锁泄漏；
     * 错误向上抛给调用方决定告警方式。
     */
    async close() {
      await loading.catch(() => undefined)
      try {
        await flushPending()
      } finally {
        await store.close()
      }
    },
  }

  ;(session as unknown as { _loading: Promise<void> })._loading = loading

  return session
}

/** 等 createSession 返回的实例 load() 完成。 */
export function awaitSessionReady(session: Session): Promise<void> {
  return (session as unknown as { _loading: Promise<void> })._loading
}
