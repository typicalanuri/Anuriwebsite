/**
 * Fetches a web page and extracts its main text with Readability, for V1b
 * (name + address on the official site) and V4 (claims backed by the page).
 * The text is untrusted web content: callers must quote it as data in prompts.
 */
import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import { assertPublicHttpUrl } from './url-check.ts'

export interface PageText {
  url: string
  finalUrl: string
  title: string | null
  /** Main article text, whitespace-collapsed and capped at `maxChars`. */
  text: string
  /**
   * All of the page's text (header, sidebars, footer too), capped at `maxChars`.
   * Addresses often sit outside the main article, where Readability drops them.
   */
  allText: string
  /** From article metadata, when the page publishes one (used for V2/V7 recency). */
  publishedTime: string | null
  truncated: boolean
  /** Outbound http(s) links (absolute), so place websites come from the page, never from the LLM. */
  links: PageLink[]
}

export interface PageLink {
  text: string
  href: string
}

const MAX_LINKS = 150

const MAX_HTML_BYTES = 2_000_000

/** Reads at most `limit` bytes of a response body, so a huge page can't exhaust memory. */
async function readCapped(res: Response, limit: number): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < limit) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  await reader.cancel()
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, limit))
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim()

interface TextNodeLike {
  nodeType: number
  textContent: string | null
  childNodes: ArrayLike<TextNodeLike>
}

/**
 * Like `textContent`, but with a space between elements, so "<p>GA 30324</p><p>Call us</p>"
 * doesn't become "GA 30324Call us" and break the verbatim address/name checks.
 */
function spacedText(node: TextNodeLike | null | undefined): string {
  if (!node) return ''
  if (node.nodeType === 3) return node.textContent ?? '' // text node
  if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return '' // comments etc.
  return collapse(Array.from(node.childNodes, spacedText).join(' '))
}

export async function fetchPageText(
  raw: string,
  options: { timeoutMs?: number; maxChars?: number; fetch?: typeof fetch } = {},
): Promise<PageText> {
  const url = assertPublicHttpUrl(raw)
  const maxChars = options.maxChars ?? 20_000
  const res = await (options.fetch ?? fetch)(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; anuri-verifier/0.1; +https://anuri.app)', Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${raw}`)
  const contentType = res.headers.get('content-type') ?? ''
  if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) throw new Error(`Not an HTML page (${contentType || 'no content type'}): ${raw}`)

  const html = await readCapped(res, MAX_HTML_BYTES)
  const { document } = parseHTML(html)
  const publishedTime =
    document.querySelector('meta[property="article:published_time"]')?.getAttribute('content') ??
    document.querySelector('time[datetime]')?.getAttribute('datetime') ??
    null
  const links = pageLinks(document, res.url || url.toString())
  // Footers often hold the street address that V1b needs, and Readability may drop them.
  const footer = spacedText(document.querySelector('footer'))

  const fallbackBody = spacedText(document.body)
  const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]).parse()
  const body = article?.content ? spacedText(parseHTML(`<!doctype html><html><body>${article.content}</body></html>`).document.body) : fallbackBody
  const full = footer && !body.includes(footer) ? `${body} ${footer}` : body

  return {
    url: raw,
    finalUrl: res.url || url.toString(),
    title: article?.title?.trim() || document.querySelector('title')?.textContent?.trim() || null,
    text: full.slice(0, maxChars),
    allText: fallbackBody.slice(0, maxChars),
    publishedTime: article?.publishedTime ?? publishedTime,
    truncated: full.length > maxChars,
    links,
  }
}

/** Links to other pages with readable text, made absolute, de-duplicated by URL. */
function pageLinks(document: { querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null; textContent: string | null }> }, base: string): PageLink[] {
  const seen = new Set<string>()
  const links: PageLink[] = []
  for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
    let href: string
    try {
      href = new URL(anchor.getAttribute('href') ?? '', base).toString()
    } catch {
      continue
    }
    const text = collapse(anchor.textContent ?? '')
    if (!/^https?:/.test(href) || !text || seen.has(href)) continue
    seen.add(href)
    links.push({ text: text.slice(0, 80), href })
    if (links.length >= MAX_LINKS) break
  }
  return links
}
