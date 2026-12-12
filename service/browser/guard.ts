/**
 * 浏览器请求守卫：只放行 http/https 的公网地址。
 *
 * 应用自身的 Koa 服务与用户本机进程都监听回环/私网——模型驱动的渲染不能变成 SSRF 探针。
 * v1 按 URL 字面量拦截（协议 + 主机名）；域名解析到私网（DNS rebinding）留 v2。
 * 纯函数、零 Electron 依赖，可直接在 node 下冒烟。
 */

/** 请求是否应被拦截：非 http(s) 协议、回环/私网/本机地址一律拦截。 */
export function isBlockedRequestUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return true
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true
  return isBlockedHostname(url.hostname)
}

function isBlockedHostname(hostname: string): boolean {
  // WHATWG URL 已把十进制/八进制/短式 IPv4 归一为点分四段；这里再去掉 IPv6 括号与尾点。
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host.includes(':')) return isBlockedIpv6(host)
  return isBlockedIpv4(host)
}

/** IPv4 字面量：回环/私有/链路本地/CGNAT；域名返回 false（v1 不做 DNS 解析）。 */
function isBlockedIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (m === null) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
}

/** IPv6 字面量：回环/未指定/唯一本地/链路本地/站点本地/IPv4 映射。 */
function isBlockedIpv6(host: string): boolean {
  if (host === '::' || host === '::1') return true
  if (/^f[cd]/.test(host)) return true
  if (/^fe[89a-f]/.test(host)) return true
  const mapped = /^::ffff:(.+)$/.exec(host)
  if (mapped === null) return false
  const v4 = mapped[1]!
  if (v4.includes('.')) return isBlockedIpv4(v4)
  // ::ffff:7f00:1 十六进制形式：两个 16 位组拼回 IPv4 再判。
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v4)
  if (hex === null) return false
  const hi = parseInt(hex[1]!, 16)
  const lo = parseInt(hex[2]!, 16)
  return isBlockedIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
}
