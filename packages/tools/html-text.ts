/**
 * HTML → 模型可读文本：web_fetch（静态抓取）与 browser（渲染后 DOM）共用的提取管线。
 *
 * 能力层（fetch / 离屏渲染）只交原始 HTML；「给模型看什么」归工具层：
 * 去噪、链接绝对化、表格 pipe 行、块级换行、空白归一，输出按字符预算截断。
 */

// slim 入口只含 htmlparser2：主入口连带的 undici / encoding-sniffer→iconv-lite 链
// 有 CJS 动态 require，bundle 进 ESM 后启动即崩；本文件只需 load(html) 解析字符串。
import { load } from 'cheerio/slim'

/** 输出字符预算：超出截断并提示。 */
export const MAX_OUTPUT_CHARS = 20_000

/** HTML → 结构保持的可读文本：去噪、链接绝对化、表格 pipe 行、块级换行、空白归一。 */
export function extractText(html: string, baseUrl: string): string {
  const $ = load(html)
  const title = $('title').first().text().replace(/\s+/g, ' ').trim()
  $('script,style,noscript,template,svg,iframe,head,nav').remove()

  // 链接保留为 [text](绝对 href)，便于引用与顺着链接继续抓取。
  $('a[href]').each((_, el) => {
    const $el = $(el)
    const href = $el.attr('href') ?? ''
    const label = $el.text().replace(/\s+/g, ' ').trim()
    if (label === '' || href === '' || href.startsWith('#')) return
    let abs = href
    try {
      abs = new URL(href, baseUrl).href
    } catch {
      // 非法 href 沿用原值
    }
    $el.replaceWith(`[${label}](${abs})`)
  })

  $('td,th').each((_, el) => {
    $(el).append(' | ')
  })
  $('br').replaceWith('\n')
  $('p,div,section,article,li,tr,h1,h2,h3,h4,h5,h6,blockquote,pre,table,ul,ol').each((_, el) => {
    $(el).prepend('\n').append('\n')
  })

  const root = $('article').first().length > 0 ? $('article').first()
    : $('main').first().length > 0 ? $('main').first()
      : $('body').first().length > 0 ? $('body').first() : $('html').first()

  const body = root.text()
    .replace(/[ \t\u00a0]+/g, ' ')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')

  return title === '' ? body : `${title}\n\n${body}`
}

/** 按输出预算截断，保留总长提示。 */
export function truncateText(text: string): string {
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…（内容过长已截断，共 ${text.length} 字符）`
    : text
}
