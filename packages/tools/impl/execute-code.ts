/**
 * execute_code —— 在 VM 沙箱中执行 JavaScript 代码（PTC 模式）。
 *
 * 让模型生成代码来调用工具，而非传统的 JSON 工具调用。适合复杂任务：
 *   - 需要循环、条件、组合多个工具
 *   - 批量处理（如读取多个文件、统计分析）
 *   - 中间结果处理（如解析 JSON、过滤数据）
 *
 * 实现：Node.js 内置 node:vm 模块，进程内沙箱。
 *   - 工具函数注入沙箱全局作用域（async 函数，返回 content 字符串）
 *   - console.log/info/warn/error 捕获输出
 *   - 支持 return 语句返回最终结果
 *   - 超时限制 30 秒
 *   - 收集工具产出的 artifacts
 *
 * 安全说明：node:vm 不是安全边界，仅用于验证 PTC 价值。
 *   生产环境应切换到 isolated-vm 或子进程隔离。
 */

import vm from 'node:vm'
import { STRUCTURED_DATA_KEY } from '../types.ts'
import type { Tool, ToolExecution, ToolFactory, ToolResult, ToolScratchApi } from '../types.ts'

/** 沙箱超时（毫秒）。 */
const TIMEOUT_MS = 30_000
/** 超时上限（毫秒）。 */
const MAX_TIMEOUT_MS = 300_000

/** 单次输出字符预算：防止超长输出撑爆 context。 */
const MAX_OUTPUT_CHARS = 16_000

export const executeCode: ToolFactory = (ctx) => ({
  name: 'execute_code',
  uiName: '执行代码',
  description: `在沙箱中执行 JavaScript 代码，可直接调用已启用工具。

适用场景（确定性编排：逻辑可预先写定、无需开放式理解判断）：
  - 循环、条件、组合多个工具做批量文件操作
  - 数据清洗、统计聚合、格式转换、解析 JSON、过滤数据
开放式深度任务（深度调研、系统性分析、长报告、对大量文件做内容理解与提炼如逐图 OCR/识别后归纳）改用 dispatch_agent 委托执行器；即便能用代码循环调用工具完成，也不要用本工具代替。

所有已启用工具（不限于本轮发现激活的）已作为 async 函数注入全局作用域，函数名与工具名一致，参数为对象；发现门禁只约束顶层直接调用，沙箱内可组合任意已启用能力。
工具返回值：find_files 返回 [{path,size}] 数组，read_file 返回纯文本原文，可直接用 JS 处理；shell_exec 返回包含 exit code、stdout、stderr 的格式化字符串，不要读取 .stdout/.stderr。需要结构化进程输出时，使用 scratch.run，它返回 { stdout, stderr, exitCode }。工具失败时抛错而不是返回文本（如抓取 404、URL 非法），用 try/catch 接住；「没有内容」不算失败——搜索零命中返回空数组并附提示文本，照常取值即可。

代码规范：
  - 文件写入/修改优先用 write_file / edit_file（先激活），不用 shell_exec 的 cp/重定向规避其激活要求与覆盖保护
  - 用 console.log() 输出中间结果（调试用）
  - 用 return 语句返回最终结果（必需）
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
    if (!code) return 'code 不能为空'

    const rawTimeout = Number(args.timeoutMs ?? TIMEOUT_MS)
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(Math.trunc(rawTimeout), MAX_TIMEOUT_MS) : TIMEOUT_MS

    // 注入所有已启用工具（排除自身，防止递归）；发现门禁只约束顶层直调，沙箱不受其限制。
    const tools = ctx.tools.list().filter((t) => t.name !== 'execute_code')
    // 同一 run 的执行身份透传给被调用工具：会话 / agent 不因包了一层代码而丢失。
    const sandbox = createSandbox(tools, ctx.scratch, execution)

    // 执行代码
    return runInSandbox(code, sandbox, timeoutMs)
  },
})

// —— 沙箱构建 ——

interface SandboxContext {
  console: {
    log: (...args: unknown[]) => void
    info: (...args: unknown[]) => void
    warn: (...args: unknown[]) => void
    error: (...args: unknown[]) => void
  }
  logs: string[]
  artifacts: unknown[]
  [key: string]: unknown
}

/** 构建沙箱上下文：注入工具函数 + console 捕获 + 会话暂存目录。 */
function createSandbox(tools: Tool[], scratch: ToolScratchApi | undefined, execution: ToolExecution | undefined): SandboxContext {
  const logs: string[] = []
  const artifacts: unknown[] = []

  const sandbox: SandboxContext = {
    logs,
    artifacts,
    // 注入基础全局：VM context 默认没有 Node 全局。定时器用于延时/轮询，
    // Buffer / TextEncoder 用于算字节长度与编解码——这些是最常见的踩空点。
    setTimeout,
    clearTimeout,
    Buffer,
    TextEncoder,
    TextDecoder,
    console: {
      log: (...args) => logs.push(formatArgs(args)),
      info: (...args) => logs.push(`[INFO] ${formatArgs(args)}`),
      warn: (...args) => logs.push(`[WARN] ${formatArgs(args)}`),
      error: (...args) => logs.push(`[ERROR] ${formatArgs(args)}`),
    },
  }

  // 注入工具函数：包装 tool.run，优先返回结构化结果，否则 content 字符串
  for (const tool of tools) {
    sandbox[tool.name] = async (args: Record<string, unknown>) => {
      const result = await tool.run(args, execution)
      if (typeof result === 'string') return result

      // 收集 artifacts
      if (result.data?.artifacts) {
        const items = result.data.artifacts
        if (Array.isArray(items)) artifacts.push(...items)
      }

      // 失败抛错而不是回传文本：否则「抓取失败：HTTP 404」这类否定结果会被当成正常数据
      // 继续参与后续处理，调用方的 try/catch 也永远不触发。
      if (result.ok === false) throw new Error(result.content)

      // PTC 优先返回结构化结果（免解析）；未提供 structured 的工具回退 content 字符串。
      const structured = result.data?.[STRUCTURED_DATA_KEY]
      return structured !== undefined ? structured : result.content
    }
  }

  // 注入会话暂存目录：只暴露「取路径 + 读写列举」，越界规则由能力层执行，
  // 沙箱内拿不到任意路径写权限。
  if (scratch !== undefined) {
    sandbox.scratch = {
      dir: () => scratch.dir(),
      write: (relPath: string, content: string) => scratch.write(relPath, content),
      read: (relPath: string) => scratch.read(relPath),
      list: () => scratch.list(),
      run: (relPath: string, args?: string[], options?: { timeoutMs?: number }) => scratch.run(relPath, args, options),
    }
  }

  return sandbox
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

/** 在沙箱中执行代码，返回工具结果。 */
async function runInSandbox(code: string, sandbox: SandboxContext, timeoutMs: number): Promise<ToolResult> {
  const context = vm.createContext(sandbox)

  try {
    // 包装成 async 函数，支持 return 语句
    const wrappedCode = `(async () => { ${code} })()`
    const script = new vm.Script(wrappedCode, {
      filename: 'execute_code.js',
    })

    // 同步段超时：node:vm 的 timeout 只能中断同步执行，await 之后即失效。
    const result = script.runInContext(context, {
      timeout: timeoutMs,
      breakOnSigint: true,
    }) as Promise<unknown>

    // 异步段超时：withTimeout 放弃等待并返回超时错误；无法真正终止 VM 内仍在跑的异步操作。
    const returnValue = await withTimeout(result, timeoutMs)

    // 合并输出：logs + return value
    const output = buildOutput(sandbox.logs, returnValue)

    return {
      content: output,
      ...(sandbox.artifacts.length > 0 ? { data: { artifacts: sandbox.artifacts } } : {}),
    }
  } catch (error) {
    // 执行错误：返回错误信息 + 已输出日志。必须显式 ok:false——
    // 纯字符串会被循环视为成功，日志与界面就会把失败记成成功。
    const errorMsg = error instanceof Error ? error.message : String(error)
    const output = buildOutput(sandbox.logs, undefined, errorMsg)

    return {
      ok: false,
      content: output,
    }
  }
}

/** 给 Promise 加超时：超时即 reject；timer unref + finally 清理，不泄漏、不阻止进程退出。 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`执行超时（${timeoutMs}ms）`)), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer))
}

/** 构建输出：日志 + 返回值 / 错误信息，超长截断。 */
function buildOutput(logs: string[], returnValue: unknown, errorMsg?: string): string {
  const parts: string[] = []

  // 日志部分
  if (logs.length > 0) {
    parts.push('--- console 输出 ---')
    parts.push(logs.join('\n'))
  }

  // 返回值或错误
  if (errorMsg !== undefined) {
    parts.push('--- 执行错误 ---')
    parts.push(errorMsg)
  } else if (returnValue !== undefined) {
    parts.push('--- 返回值 ---')
    parts.push(
      typeof returnValue === 'object'
        ? JSON.stringify(returnValue, null, 2)
        : String(returnValue),
    )
  } else if (logs.length === 0) {
    // 无日志且无返回值
    parts.push('代码执行完成，无输出。请用 return 语句返回结果，或用 console.log() 输出。')
  }

  const output = parts.join('\n')

  // 超长截断
  if (output.length > MAX_OUTPUT_CHARS) {
    return `${output.slice(0, MAX_OUTPUT_CHARS)}\n\n（输出过长已截断，共 ${output.length} 字符）`
  }

  return output
}
