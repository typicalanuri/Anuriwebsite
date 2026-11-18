/**
 * V3 "website works": the URL answers 2xx/3xx within 5 s, following redirects.
 * URLs come from web search results, so only public http(s) addresses are fetched.
 */

export class UnsafeUrlError extends Error {}

const PRIVATE_HOST = [
  /^localhost$/i,
  /\.local(host)?$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./, // link-local, incl. cloud metadata services
  /^0\./,
  /^\[?::1\]?$/,
  /^\[?f[cd][0-9a-f]{2}:/i, // IPv6 unique local
  /^\[?fe80:/i, // IPv6 link-local
]

/** Parses a URL and rejects anything that isn't a public http(s) address. */
export function assertPublicHttpUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new UnsafeUrlError(`Not a valid URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UnsafeUrlError(`Only http(s) URLs are allowed: ${raw}`)
  if (url.username || url.password) throw new UnsafeUrlError(`URLs with credentials are not allowed: ${raw}`)
  if (PRIVATE_HOST.some((pattern) => pattern.test(url.hostname))) throw new UnsafeUrlError(`Private address: ${url.hostname}`)
  return url
}

export interface UrlCheck {
  url: string
  ok: boolean
  status: number | null
  /** Where the redirects ended. */
  finalUrl: string | null
  ms: number
  error?: string
}

const BROWSER_LIKE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; anuri-verifier/0.1; +https://anuri.app)',
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
}

export async function checkUrl(raw: string, options: { timeoutMs?: number; fetch?: typeof fetch } = {}): Promise<UrlCheck> {
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 5000
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)

  let url: URL
  try {
    url = assertPublicHttpUrl(raw)
  } catch (err) {
    return { url: raw, ok: false, status: null, finalUrl: null, ms: elapsed(), error: (err as Error).message }
  }

  try {
    const signal = AbortSignal.timeout(timeoutMs)
    let res = await doFetch(url, { method: 'HEAD', redirect: 'follow', headers: BROWSER_LIKE_HEADERS, signal })
    // Many sites reject HEAD; retry with GET before calling them broken.
    if (res.status === 403 || res.status === 405 || res.status === 501) {
      res = await doFetch(url, { method: 'GET', redirect: 'follow', headers: BROWSER_LIKE_HEADERS, signal })
      await res.body?.cancel()
    }
    // `fetch` follows redirects, so a final 3xx only appears if the redirect chain was broken.
    const ok = res.status >= 200 && res.status < 400
    return { url: raw, ok, status: res.status, finalUrl: res.url || url.toString(), ms: elapsed() }
  } catch (err) {
    const error = err instanceof Error && err.name === 'TimeoutError' ? `No answer within ${timeoutMs} ms` : (err as Error).message
    return { url: raw, ok: false, status: null, finalUrl: null, ms: elapsed(), error }
  }
}

/** "www.Example.com" and "example.com" are the same site for V3's domain comparison. */
export function siteDomain(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}
