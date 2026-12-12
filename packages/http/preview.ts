/**
 * 日志内容预览的共享工具：折叠 data URL base64，避免一张参考图把一条记录撑到上兆。
 * 纯函数、无 node 依赖——fetch 层的 20 字符预览与模型层的 body/result 记录共用同一套折叠规则。
 */

/** 内嵌图片（data URL）：生图 / 图理解请求会带整张参考图，原样写日志会让一条记录上兆。 */
const DATA_URL = /data:[^;,\s]+;base64,[A-Za-z0-9+/=]+/g

/** 把 data URL base64 折叠为长度占位符，返回 base64-free 内容；不截断。 */
export function foldBase64(value: string): string {
  return value.replace(DATA_URL, (match) => `<base64 ${match.length} chars>`)
}
