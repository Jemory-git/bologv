/**
 * 全局 shim：TypeScript 不认识的东西都在这里声明。
 *
 * 1. 非代码资源：.md 由 esbuild 的 text loader 烘焙进 bundle，这里只声明其默认导出为字符串。
 * 2. 无类型第三方包：只有社区 @types 且版本滞后的依赖，按 any 使用（调用点自行收窄）。
 *
 * 注意：本文件必须是纯脚本（无顶层 import/export），通配符环境模块声明才能全局生效；
 * 一旦变成模块，declare module '*.md' 会被当作 augmentation 而失效。
 */

declare module '*.md' {
  const content: string
  export default content
}

/** ffmpeg 安装用的解压库：无官方类型，按需取用的少数字段由调用点自行收窄。 */
declare module 'yauzl'
