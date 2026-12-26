/**
 * execute_code —— 在 VM 沙箱中执行 JavaScript 代码（PTC 模式）。
 *
 * 让模型生成代码来调用工具，而非传统的 JSON 工具调用。适合复杂任务：
 *   - 需要循环、条件、组合多个工具
 *   - 批量处理（如读取多个文件、统计分析）
 *   - 中间结果处理（如解析 JSON、过滤数据）
 *
 * 实现：Node.js 内置 node:vm 模块，进程内沙箱。
 *   - 工具函数注入沙箱全局作用域（async 函数，优先返回结构化结果）
 *   - console.log/info/warn/error 捕获输出，按滑动窗口限量
 *   - 支持 return 语句返回最终结果
 *   - 同步段由 vm timeout 中断，异步段与剩余预算、取消信号竞速
 *   - 收集工具产出的 artifacts
 *
 * 安全说明：node:vm 不是安全边界，仅用于验证 PTC 价值。注入的宿主函数可经
 *   `fn.constructor('return process')()` 拿回 Node 环境，逃逸路径是现成的。
 *   换运行时也只解决一半：worker 与子进程提供强制终止，但逃逸后仍是同一用户权限；
 *   isolated-vm 有真隔离，却不支持沙箱内 await 工具。真要隔离，方向是子进程 + 能力通道。
 */

import vm from 'node:vm'
import { ARTIFACTS_DATA_KEY, STRUCTURED_DATA_KEY } from '../types.ts'
import type { ApprovalWaitState, Tool, ToolExecution, ToolFactory, ToolResult, ToolScratchApi } from '../types.ts'
import { createPausableTimer, type PausableTimer } from '../capabilities/wait.ts'

/** 沙箱超时（毫秒）。 */
const TIMEOUT_MS = 30_000
/** 超时上限（毫秒）。 */
const MAX_TIMEOUT_MS = 300_000

/** 单次输出字符预算：防止超长输出撑爆 context。 */
const MAX_OUTPUT_CHARS = 16_000

/** 单条日志上限：一条巨型 JSON 不该独自占满整个窗口。 */
const MAX_LOG_LINE_CHARS = 4_000

/** 统计明细上限：失败按「工具 + 错误」聚合，最多列这么多类。 */
const MAX_STATS_GROUPS = 8

/** 统计里单条错误的字符上限。 */
const MAX_STATS_ERROR_CHARS = 80

/**
 * 日志缓冲上限 = 展示预算 + 单条上限。
 * 展示只取缓冲区尾部，回收按整条丢弃；最坏一次丢满一条，
 * 多留这一条才能保证丢完之后仍有完整一份展示量。
 */
const MAX_LOG_CHARS = MAX_OUTPUT_CHARS + MAX_LOG_LINE_CHARS

export const executeCode: ToolFactory = (ctx) => ({
  name: 'execute_code',
  uiName: '执行代码',
  description: `在沙箱中执行 JavaScript 代码，可直接调用已启用工具。

适用场景（确定性编排：逻辑可预先写定、无需开放式理解判断）：
  - 循环、条件、组合多个工具做批量文件操作
  - 数据清洗、统计聚合、格式转换、解析 JSON、过滤数据
开放式深度任务（深度调研、系统性分析、长报告、对大量文件做内容理解与提炼如逐图 OCR/识别后归纳）改用 dispatch_agent 委托执行器；即便能用代码循环调用工具完成，也不要用本工具代替。

所有已启用工具（不限于本轮发现激活的）已作为 async 函数注入全局作用域，函数名与工具名一致，参数为对象；发现门禁只约束顶层直接调用，沙箱内可组合任意已启用能力。
工具返回值：find_files 返回 [{path,size}] 数组，read_file 返回纯文本原文，可直接用 JS 处理；返回值来自沙箱外的 realm，判断类型用 Array.isArray / typeof，instanceof 恒为 false。shell_exec 返回包含 exit code、stdout、stderr 的格式化字符串，不要读取 .stdout/.stderr。需要结构化进程输出时，使用 scratch.run，它返回 { stdout, stderr, exitCode }。工具失败时抛错而不是返回文本（如抓取 404、URL 非法），用 try/catch 接住；「没有内容」不算失败——搜索零命中返回空数组并附提示文本，照常取值即可。

代码规范：
  - 文件写入/修改优先用 write_file / edit_file（先激活），不用 shell_exec 的 cp/重定向规避其激活要求与覆盖保护
  - 用 console.log() 输出中间结果（调试用）
  - 用 return 语句返回最终结果（必需）
  - 输出超过约 1.6 万字符会截断，完整正文同时写入 scratch 并在结果里给出路径，需要时用 scratch.read 分段取
  - 支持 async/await，代码自动包装为 async 函数
  - 沙箱全局只有 console、setTimeout/clearTimeout、Buffer、TextEncoder/TextDecoder、工具函数与 scratch；没有 process、require、fetch、fs 等 Node/浏览器能力——联网用 web_fetch，读写文件用 read_file/write_file
  - 默认超时 30 秒（可传 timeoutMs 调整）；同步死循环可中断，await 的异步操作超时只放弃等待

批量慢调用（识图/抓取等单次秒级以上的工具）：
  - 批大小按 timeoutMs ÷ 单次耗时 估算、贴近上限留余量；别保守小批——小批把同一批活拆成多步，空耗步数预算
  - 分块并发（每块 Promise.all 若干条）而非逐条顺序 await；块大小看端点并发能力，失败的那条单独重试
  - 每条一完成就 scratch.write 落盘（并发下同样），不等整批结束；异步超时只放弃等待不终止，逐条落盘才保得住已完成部分
  - return 只回摘要（条数/落盘路径/失败清单），数据本体留 scratch，避免超长输出被截断

会话暂存目录（scratch）：
  - 每个会话有一个与项目目录隔离的可写目录，用于落盘中间产物、临时脚本、抓取数据
  - await scratch.dir() 取得绝对路径（不存在时自动创建）
  - await scratch.write('data.json', text) 写入（相对路径基于暂存目录），返回绝对路径
  - await scratch.read('data.json') 读取；await scratch.list() 列举条目
  - await scratch.run('script.cjs', ['arg1']) 执行暂存目录里的脚本（JS 用内置 Node 跑、.py 用 python；不经过 shell，无需拼引号），返回 { stdout, stderr, exitCode }
  - 这里的文件不会被写入项目仓库，删除会话时一并清理

示例：
\`\`\`javascript
// 分块并发 + 逐条落盘 + 只回摘要（批量慢调用，如识图）
const files = JSON.parse(await scratch.read('manifest.json')).files;
const CHUNK = 8, ok = [], failed = [];
for (let i = 0; i < files.length; i += CHUNK) {
  const rs = await Promise.all(files.slice(i, i + CHUNK).map(async (f) => {
    try {
      const r = await understand_image({ path: f.abs, prompt: '抽取表格原文' });
      await scratch.write('raw/' + f.name + '.json', JSON.stringify(r)); // 每条完成即落盘
      return { f: f.name, ok: true };
    } catch (e) { return { f: f.name, ok: false }; }
  }));
  rs.forEach(r => (r.ok ? ok : failed).push(r.f));
}
return JSON.stringify({ total: files.length, ok: ok.length, failed });
\`\`\``,
  parameters: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description: '要执行的 JavaScript 代码（async 函数体），必须包含 return 语句返回最终结果',
      },
      timeoutMs: {
        type: 'integer',
        description: `可选。超时毫秒数（默认 ${TIMEOUT_MS}，上限 ${MAX_TIMEOUT_MS}）。同步死循环可被中断；await 中的异步操作超时只放弃等待、返回超时错误，不能真正终止`,
      },
    },
    required: ['code'],
  },
  async run(args, execution) {
    const code = String(args.code ?? '').trim()
    if (!code) return { ok: false, content: 'code 不能为空' }

    const rawTimeout = Number(args.timeoutMs ?? TIMEOUT_MS)
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(Math.trunc(rawTimeout), MAX_TIMEOUT_MS) : TIMEOUT_MS

    // 注入所有已启用工具（排除自身，防止递归）；发现门禁只约束顶层直调，沙箱不受其限制。
    const tools = ctx.tools.list().filter((t) => t.name !== 'execute_code')
    // 同一 run 的执行身份透传给被调用工具：会话 / agent 不因包了一层代码而丢失。
    const sandbox = createSandbox(tools, ctx.scratch, execution)

    // 执行代码：取消信号一并下传，用户停止时不必等满超时。
    return runInSandbox(code, sandbox, {
      timeoutMs,
      signal: execution?.signal,
      scratch: ctx.scratch,
      approvalWait: execution?.approvalWait,
    })
  },
})

// —— 沙箱构建 ——

interface SandboxGlobals {
  console: {
    log: (...args: unknown[]) => void
    info: (...args: unknown[]) => void
    warn: (...args: unknown[]) => void
    error: (...args: unknown[]) => void
  }
  [key: string]: unknown
}

interface Sandbox {
  /**
   * 注入 VM 的全局作用域。收集器不放在这里——context 的自有属性会变成沙箱全局，
   * 既超出 description 承诺的全局清单，也会让沙箱内的一次赋值把属性与闭包掰成两份。
   */
  globals: SandboxGlobals
  /** 执行期累积的 console 输出（宿主侧状态）。 */
  logs: string[]
  /** 被调工具上报的产物清单（宿主侧状态）。 */
  artifacts: unknown[]
  /** 每次嵌套工具调用的结果；脚本自己 try/catch 吞掉也照样记录。 */
  stats: ToolCallStat[]
  /**
   * 执行结束后毒化沙箱：VM 内可能还有没被 await 的残留任务，
   * 它们不该再产生日志、工具调用、暂存写入或新的定时器。
   */
  end(): void
}

/** 一次嵌套工具调用的结果：只留工具名与失败摘要，不存正文。 */
interface ToolCallStat {
  name: string
  ok: boolean
  /** 失败时的首行错误，用于聚合展示。 */
  error?: string
}

/** 构建沙箱：注入全局与工具，宿主侧持有日志、产物与调用统计收集器。 */
function createSandbox(tools: Tool[], scratch: ToolScratchApi | undefined, execution: ToolExecution | undefined): Sandbox {
  const logs: string[] = []
  const artifacts: unknown[] = []
  const stats: ToolCallStat[] = []
  let logChars = 0
  let ended = false

  // 日志窗口：展示取尾部，回收也从头部整条丢——方向反了会先把最有价值的近期日志挤掉。
  const pushLog = (prefix: string, args: unknown[]): void => {
    // 静默丢弃而不是抛错：此时已无观察者，抛错只会变成未处理拒绝。
    if (ended) return

    const text = formatArgs(args)
    const line = `${prefix}${text.length > MAX_LOG_LINE_CHARS ? clampLogLine(text) : text}`

    logs.push(line)
    logChars += line.length
    while (logChars > MAX_LOG_CHARS) {
      const dropped = logs.shift()
      if (dropped === undefined) break
      logChars -= dropped.length
    }
  }

  const globals: SandboxGlobals = {
    // 注入基础全局：VM context 默认没有 Node 全局。定时器用于延时/轮询，
    // Buffer / TextEncoder 用于算字节长度与编解码——这些是最常见的踩空点。
    setTimeout: (...args: Parameters<typeof setTimeout>) => (ended ? undefined : setTimeout(...args)),
    clearTimeout,
    Buffer,
    TextEncoder,
    TextDecoder,
    console: {
      log: (...args) => pushLog('', args),
      info: (...args) => pushLog('[INFO] ', args),
      warn: (...args) => pushLog('[WARN] ', args),
      error: (...args) => pushLog('[ERROR] ', args),
    },
  }

  // 注入工具函数：包装 tool.run，优先返回结构化结果，否则 content 字符串
  for (const tool of tools) {
    globals[tool.name] = async (args: Record<string, unknown>) => {
      // 结束后悬停而非抛错：残留调用通常没有被 await，抛错会变成未处理拒绝。
      if (ended) return frozen()

      let result: ToolResult
      try {
        result = await tool.run(args, execution)
      } catch (error) {
        // 先记录再抛出：脚本自己 try/catch 接住异常，也不该让这次失败从统计里消失。
        stats.push({ name: tool.name, ok: false, error: errorSummary(describeError(error)) })
        throw error
      }

      // 收集 artifacts
      const items = result.data?.[ARTIFACTS_DATA_KEY]
      if (Array.isArray(items)) artifacts.push(...items)

      // 失败抛错而不是回传文本：否则「抓取失败：HTTP 404」这类否定结果会被当成正常数据
      // 继续参与后续处理，调用方的 try/catch 也永远不触发。
      if (!result.ok) {
        stats.push({ name: tool.name, ok: false, error: errorSummary(result.content) })
        throw new Error(result.content)
      }

      stats.push({ name: tool.name, ok: true })

      // PTC 优先返回结构化结果（免解析）；未提供 structured 的工具回退 content 字符串。
      const structured = result.data?.[STRUCTURED_DATA_KEY]
      return structured !== undefined ? structured : result.content
    }
  }

  // 注入会话暂存目录：只暴露「取路径 + 读写列举」，越界规则由能力层执行，
  // 沙箱内拿不到任意路径写权限。
  if (scratch !== undefined) {
    globals.scratch = {
      dir: () => scratch.dir(),
      write: (relPath: string, content: string) => (ended ? frozen() : scratch.write(relPath, content)),
      read: (relPath: string) => scratch.read(relPath),
      list: () => scratch.list(),
      run: (relPath: string, args?: string[], options?: { timeoutMs?: number }) =>
        ended ? frozen() : scratch.run(relPath, args, { ...options, execution }),
    }
  }

  return {
    globals,
    logs,
    artifacts,
    stats,
    end: () => {
      ended = true
    },
  }
}

/** 单条日志裁剪：保留头尾——开头是结构，结尾常是结论。 */
function clampLogLine(text: string): string {
  const note = `\n…（单条日志超过 ${MAX_LOG_LINE_CHARS} 字符，已截断，原始 ${text.length} 字符）…\n`
  const keep = Math.max(0, MAX_LOG_LINE_CHARS - note.length)
  const head = Math.ceil(keep / 2)
  return `${text.slice(0, head)}${note}${text.slice(text.length - (keep - head))}`
}

/** 悬停 promise：残留代码 await 它会永久停住，既不产生副作用，也不会变成未处理拒绝。 */
function frozen(): Promise<never> {
  return new Promise<never>(() => {})
}

/** 格式化 console 参数：对象转 JSON，其他转字符串。 */
function formatArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (arg === null) return 'null'
      if (arg === undefined) return 'undefined'
      if (typeof arg === 'object') {
        try {
          return JSON.stringify(arg, null, 2)
        } catch {
          return String(arg)
        }
      }
      return String(arg)
    })
    .join(' ')
}

// —— 代码执行 ——

interface SandboxRunOptions {
  timeoutMs: number
  /** 本轮的取消信号；触发即抛错，由循环按取消收尾。 */
  signal: AbortSignal | undefined
  /** 输出超预算时用于落盘完整正文；元信息上下文下为 undefined，此时只截断。 */
  scratch: ToolScratchApi | undefined
  /** 审批挂起期间暂停异步预算计时。 */
  approvalWait: ApprovalWaitState | undefined
}

/** 在沙箱中执行代码，返回工具结果。 */
async function runInSandbox(code: string, sandbox: Sandbox, options: SandboxRunOptions): Promise<ToolResult> {
  const { timeoutMs, signal, scratch, approvalWait } = options
  // 包装成 async 函数，支持 return / await。首尾换行是必需的：单行拼接时，代码以行注释
  // 结尾会把收尾的 `})()` 一并注释掉；lineOffset 让报错行号对齐模型写下的行号。
  const wrappedCode = `(async () => {\n${code}\n})()`

  // 编译独立于执行：语法错误意味着一个工具都没调用、一个文件都没写，与「跑到一半失败」
  // 的重试语义完全不同，必须分开表达，否则模型会把两侧的失败当成同一类。
  let script: vm.Script
  try {
    script = new vm.Script(wrappedCode, {
      filename: 'execute_code.js',
      lineOffset: -1,
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      content: `--- 代码未能编译 ---\n${reason}\n（未执行任何工具调用，可修正后直接重试；此类报错多为括号或引号未闭合。）`,
    }
  }

  const context = vm.createContext(sandbox.globals)
  // 两段共用一份预算：同步段吃掉的时长要从异步段扣掉，否则实际超时是两倍 timeoutMs。
  const startedAt = Date.now()

  try {
    // 同步段超时：node:vm 的 timeout 只能中断同步执行，await 之后即失效。
    const result = script.runInContext(context, {
      timeout: timeoutMs,
      breakOnSigint: true,
    }) as Promise<unknown>

    // 异步段：与剩余预算、取消信号竞速。两者都只放弃等待，无法终止 VM 内仍在跑的异步操作。
    const returnValue = await untilSettled(result, {
      remainingMs: Math.max(0, timeoutMs - (Date.now() - startedAt)),
      totalMs: timeoutMs,
      signal,
      approvalWait,
    })

    // 合并输出：logs + return value + 嵌套调用统计
    return {
      ok: true,
      content: await buildOutput(sandbox.logs, { returnValue }, scratch, sandbox.stats),
      ...artifactData(sandbox.artifacts),
    }
  } catch (error) {
    // 用户取消不是工具失败：抛给循环按 run/aborted 收尾，不记成一次失败的工具结果。
    if (signal?.aborted === true) throw error

    // 执行错误：返回错误信息 + 已输出日志。必须显式 ok:false——
    // 纯字符串会被循环视为成功，日志与界面就会把失败记成成功。
    // 失败前已经产出的产物照样上报：那段工作确实发生过，不该因为最后一行抛错就消失。
    return {
      ok: false,
      content: await buildOutput(sandbox.logs, { errorMsg: describeError(error) }, scratch, sandbox.stats),
      ...artifactData(sandbox.artifacts),
    }
  } finally {
    // 成功、超时、取消、报错都算结束，一律毒化：残留任务从这里开始不再有任何出口。
    sandbox.end()
  }
}

/**
 * 错误描述：消息 + 第一个指向模型代码的栈帧（lineOffset 已把行号对齐到模型写下的行）。
 * 沙箱抛出的错误来自 VM realm，`instanceof Error` 在宿主侧恒为 false，只能按字段形状取栈。
 */
function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const stack = (error as { stack?: unknown } | null)?.stack
  if (typeof stack !== 'string') return message

  const frame = stack.split('\n').find((line) => line.includes('execute_code.js:'))
  return frame === undefined ? message : `${message}\n${frame.trim()}`
}

/** 统计用的错误摘要：只取首行并限长，避免把整段正文塞进统计。 */
function errorSummary(text: string): string {
  const first = text.split('\n', 1)[0]?.trim() ?? ''
  return first.length > MAX_STATS_ERROR_CHARS ? `${first.slice(0, MAX_STATS_ERROR_CHARS)}…` : first
}

/**
 * 与剩余预算、取消信号竞速：任一先到即 reject。
 * timer unref + finally 清理，不泄漏、不阻止进程退出；abort 监听在结算后同样移除。
 */
function untilSettled<T>(
  promise: Promise<T>,
  guard: { remainingMs: number; totalMs: number; signal: AbortSignal | undefined; approvalWait: ApprovalWaitState | undefined },
): Promise<T> {
  const { signal, approvalWait } = guard
  let timer: PausableTimer
  let onAbort: (() => void) | undefined

  const exits: Promise<never>[] = [
    new Promise<never>((_resolve, reject) => {
      timer = createPausableTimer(
        guard.remainingMs,
        () => reject(new Error(`执行超时（${guard.totalMs}ms 预算用尽）`)),
        { unref: true },
      )
    }),
  ]
  const unsubscribeWait = approvalWait?.subscribe((waiting) => {
    if (waiting) timer.pause()
    else timer.resume()
  }) ?? (() => {})

  if (signal !== undefined) {
    exits.push(
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error('执行已取消'))
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    )
  }

  return Promise.race([promise, ...exits]).finally(() => {
    timer.stop()
    unsubscribeWait()
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
  })
}

/** 产物清单按约定键挂到 data；没有产物时整个键不出现。 */
function artifactData(artifacts: unknown[]): Pick<ToolResult, 'data'> {
  return artifacts.length > 0 ? { data: { [ARTIFACTS_DATA_KEY]: artifacts } } : {}
}

/**
 * 构建输出：结果段优先占预算，日志吃剩余额度并保留尾部，整体受 MAX_OUTPUT_CHARS 约束。
 * 超预算时把完整正文落盘到会话暂存目录并在正文里给出路径——截断只影响本轮上下文，信息不丢。
 * 嵌套调用统计是执行事实，永远整体追加在末尾，不参与裁剪。
 */
async function buildOutput(
  logs: string[],
  result: { returnValue?: unknown; errorMsg?: string },
  scratch: ToolScratchApi | undefined,
  stats: ToolCallStat[],
): Promise<string> {
  const statsSection = buildStatsSection(stats)
  const resultSection = buildResultSection(result.returnValue, result.errorMsg)

  if (resultSection === '' && logs.length === 0) {
    return joinStats('代码执行完成，无输出。请用 return 语句返回结果，或用 console.log() 输出。', statsSection)
  }

  const full = [buildLogSection(logs, Number.POSITIVE_INFINITY), resultSection]
    .filter((section) => section !== '')
    .join('\n')
  if (full.length <= MAX_OUTPUT_CHARS) return joinStats(full, statsSection)

  const overflowPath = await dumpOverflow(scratch, full)
  // 落盘失败必须明说：否则模型拿到的是一段被截断、又没有任何提示的正文。
  const note =
    overflowPath === undefined
      ? `\n（输出共 ${full.length} 字符，超出上限；本次没有可用的暂存目录，尾部内容已丢弃）`
      : `\n（完整输出共 ${full.length} 字符，已写入 ${overflowPath}；用 execute_code 配合 scratch.read 分段读取，read_file 读不到该目录）`

  // 结果段是交付物，先按总预算裁剪；日志只是调试信息，只能用剩下的额度，
  // 统计段要完整保留，所以连同它与正文之间的空行一起从日志额度里扣掉。
  const logBudget =
    MAX_OUTPUT_CHARS - resultSection.length - note.length - (resultSection === '' ? 0 : 1) -
    statsSection.length - (statsSection === '' ? 0 : 2)
  const body = [buildLogSection(logs, logBudget), truncateFromHead(resultSection, MAX_OUTPUT_CHARS)]
    .filter((section) => section !== '')
    .join('\n')

  return joinStats(`${body}${note}`, statsSection)
}

/** 统计段与正文之间空一行；无嵌套调用时整段省略。 */
function joinStats(body: string, statsSection: string): string {
  return statsSection === '' ? body : `${body}\n\n${statsSection}`
}

/**
 * 嵌套工具调用统计：摘要 + 失败明细。
 * 与脚本自称的结果独立——脚本吞掉异常、或把尝试数当成功数时，这一段仍反映真实调用。
 */
function buildStatsSection(stats: ToolCallStat[]): string {
  if (stats.length === 0) return ''

  const failed = stats.filter((stat) => !stat.ok)
  const lines = ['--- 工具调用 ---', `共 ${stats.length} 次：成功 ${stats.length - failed.length}，失败 ${failed.length}`]
  if (failed.length > 0) {
    lines.push('失败明细：')
    // 同工具同错误聚合，避免几十条相同失败把输出撑满。
    const groups = new Map<string, { name: string; error: string; count: number }>()
    for (const stat of failed) {
      const error = stat.error ?? ''
      const key = `${stat.name}\u0000${error}`
      const existing = groups.get(key)
      if (existing !== undefined) existing.count += 1
      else groups.set(key, { name: stat.name, error, count: 1 })
    }
    const list = [...groups.values()]
    for (const group of list.slice(0, MAX_STATS_GROUPS)) {
      lines.push(
        group.error === ''
          ? `- ${group.name} ×${group.count}`
          : `- ${group.name} ×${group.count}：${group.error}`,
      )
    }
    if (list.length > MAX_STATS_GROUPS) lines.push(`- 另有 ${list.length - MAX_STATS_GROUPS} 类失败未列出`)
  }
  return lines.join('\n')
}

/** 完整正文落盘到会话暂存目录；写入失败返回 undefined，退化成纯截断。 */
async function dumpOverflow(scratch: ToolScratchApi | undefined, text: string): Promise<string | undefined> {
  if (scratch === undefined) return undefined

  try {
    return await scratch.write(`execute-output/${Date.now()}.txt`, text)
  } catch {
    return undefined
  }
}

/** 结果段：错误信息优先于返回值——出错时返回值不可信。 */
function buildResultSection(returnValue: unknown, errorMsg?: string): string {
  if (errorMsg !== undefined) return `--- 执行错误 ---\n${errorMsg}`
  if (returnValue === undefined) return ''

  const text = typeof returnValue === 'object' ? formatReturnValue(returnValue) : String(returnValue)
  return `--- 返回值 ---\n${text}`
}

/** 序列化返回值：循环引用、BigInt 会抛，降级成字符串——不能因为格式化失败把成功的执行记成失败。 */
function formatReturnValue(value: object | null): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return `${String(value)}（返回值无法 JSON 序列化，已降级为字符串）`
  }
}

/** 日志段：只吃结果段剩下的额度，保留尾部——越接近出错点的日志越有诊断价值。 */
function buildLogSection(logs: string[], budget: number): string {
  if (logs.length === 0) return ''

  const header = '--- console 输出 ---'
  const body = logs.join('\n')
  if (header.length + 1 + body.length <= budget) return `${header}\n${body}`

  // 额度可能被结果段吃掉大半，未必是日志本身超长，按「超出剩余预算」归因才不会误导模型。
  const note = `（日志超出剩余输出预算，已截断，原始 ${body.length} 字符）`
  // 截断态多占一行说明与一个省略号换行，先扣掉再决定保留多少尾部内容。
  const keep = Math.max(0, budget - header.length - note.length - 3)
  return keep === 0 ? `${header}\n${note}` : `${header}\n${note}\n…${body.slice(body.length - keep)}`
}

/** 从头部裁剪到上限，截断处说明如何取回完整内容。 */
function truncateFromHead(text: string, limit: number): string {
  if (text.length <= limit) return text

  const note = `（返回值已截断，原始 ${text.length} 字符；请 return 摘要，或先写入 scratch 再分段读取）`
  return `${text.slice(0, Math.max(0, limit - note.length - 1))}\n${note}`
}
