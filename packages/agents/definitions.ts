/** agent 登记表：新增 agent = 新建目录 + 这里加一行。纯静态定义，不含运行期装配。 */
import type { AgentDefinition } from './types.ts'
import { assistantAgent } from './assistant/index.ts'
import { designerAgent } from './designer/index.ts'
import { researcherAgent } from './researcher/index.ts'

export const AGENTS: readonly AgentDefinition[] = [assistantAgent, designerAgent, researcherAgent]
