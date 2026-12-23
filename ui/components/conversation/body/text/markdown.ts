/**
 * 模型正文的 Markdown 渲染：marked 解析 → DOMPurify 清洗，产出可交给 v-html 的 HTML。
 *
 * 只做 GFM 子集，不接数学公式、图表等扩展：正文的可信度靠清洗保证，
 * 模型输出的原始 HTML 一并按白名单过滤。
 * 链接统一新窗口打开：应用窗口内同窗跳转会丢掉整个对话界面。
 */

import DOMPurify from 'dompurify'
import { Marked } from 'marked'

const marked = new Marked({
  gfm: true,
  // 模型正文里的单换行基本都是换行意图（列表项内尤其常见），渲染成段内换行而不是空格。
  breaks: true,
})

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (!(node instanceof HTMLAnchorElement)) return
  if (node.getAttribute('href') === null) return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'noopener noreferrer')
})

export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false }))
}
