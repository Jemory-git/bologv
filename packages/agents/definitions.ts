/** agent 登记表：新增 agent = 新建目录 + 这里加一行。纯静态定义，不含运行期装配。 */
import type { AgentDefinition } from './types.ts'
import { assistantAgent } from './assistant/index.ts'
import { coderAgent } from './coder/index.ts'

export const AGENTS: readonly AgentDefinition[] = [assistantAgent, coderAgent]
