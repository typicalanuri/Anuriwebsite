import { describe, expect, it } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'
import { fetchPageText } from '../tools/fetch-page.ts'
import { webSearch, type CreateMessage } from '../tools/search.ts'
import { assertPublicHttpUrl, checkUrl, siteDomain, UnsafeUrlError } from '../tools/url-check.ts'
import { fakeFetch } from './fixtures.ts'

describe('url-check (V3)', () => {
  it('rejects private and non-http addresses', () => {
    for (const url of ['http://localhost:3000', 'http://169.254.169.254/latest', 'http://10.0.0.5', 'file:///etc/passwd', 'https://user:pw@example.com', 'http://[::1]/']) {
      expect(() => assertPublicHttpUrl(url), url).toThrow(UnsafeUrlError)
    }
    expect(assertPublicHttpUrl('https://highlandyoga.com').hostname).toBe('highlandyoga.com')
  })

  it('passes a working site', async () => {
    const result = await checkUrl('https://highlandyoga.com', { fetch: fakeFetch(() => new Response(null, { status: 200 })) })
    expect(result).toMatchObject({ ok: true, status: 200 })
  })

  it('retries with GET when HEAD is refused', async () => {
    const fetch = fakeFetch((_url, init) => new Response('ok', { status: init?.method === 'HEAD' ? 405 : 200 }))
    expect((await checkUrl('https://example.com', { fetch })).ok).toBe(true)
    expect(fetch.calls.map((c) => c.init?.method)).toEqual(['HEAD', 'GET'])
  })

  it('fails broken and unreachable sites without throwing', async () => {
    expect((await checkUrl('https://example.com', { fetch: fakeFetch(() => new Response(null, { status: 404 })) })).ok).toBe(false)
    const down = await checkUrl('https://example.com', { fetch: fakeFetch(() => Promise.reject(new TypeError('fetch failed'))) })
    expect(down).toMatchObject({ ok: false, status: null, error: 'fetch failed' })
  })

  it('compares sites by domain', () => {
    expect(siteDomain('https://WWW.HighlandYoga.com/classes')).toBe(siteDomain('http://highlandyoga.com'))
  })
})

describe('fetch-page', () => {
  const html = `<html><head><title>Highland Yoga | Atlanta</title>
    <meta property="article:published_time" content="2026-09-01T00:00:00Z"></head>
    <body><nav>Home Classes</nav>
    <article><h1>About Highland Yoga</h1>
      <p>Highland Yoga is a women-owned studio offering sliding-scale community classes for beginners every Sunday morning.</p>
      <p>Our teachers have years of experience and every class welcomes new students, whatever their level.</p>
    </article>
    <footer>1544 Piedmont Ave NE, Atlanta, GA 30324 · (404) 555-0100</footer></body></html>`

  const page = (body: string, contentType = 'text/html; charset=utf-8') =>
    fakeFetch(() => new Response(body, { status: 200, headers: { 'content-type': contentType } }))

  it('extracts the main text, footer address and publish date', async () => {
    const result = await fetchPageText('https://highlandyoga.com/about', { fetch: page(html) })
    expect(result.text).toContain('women-owned studio offering sliding-scale')
    expect(result.text).toContain('1544 Piedmont Ave NE') // V1b needs the address
    expect(result.text).toContain('GA 30324 · (404) 555-0100')
    expect(result.text).not.toMatch(/Highland Yoga[A-Z]/) // heading and paragraph stay separate words
    expect(result.publishedTime).toBe('2026-09-01T00:00:00Z')
    expect(result.truncated).toBe(false)
  })

  it('caps the text length', async () => {
    const result = await fetchPageText('https://highlandyoga.com/about', { fetch: page(html), maxChars: 40 })
    expect(result.text).toHaveLength(40)
    expect(result.truncated).toBe(true)
  })

  it('refuses non-HTML responses and private addresses', async () => {
    await expect(fetchPageText('https://example.com/menu.pdf', { fetch: page('%PDF', 'application/pdf') })).rejects.toThrow(/Not an HTML page/)
    await expect(fetchPageText('http://127.0.0.1/admin', { fetch: page(html) })).rejects.toThrow(UnsafeUrlError)
  })
})

describe('search (Claude web search)', () => {
  const message = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn',
    content: [
      { type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: { query: 'beginner yoga Atlanta' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srv_1',
        content: [
          { type: 'web_search_result', url: 'https://highlandyoga.com', title: 'Highland Yoga', page_age: '2 months ago', encrypted_content: 'x' },
          { type: 'web_search_result', url: 'https://example.com/best-yoga-atlanta', title: 'Best yoga in Atlanta', page_age: null, encrypted_content: 'y' },
        ],
      },
      {
        type: 'text',
        text: 'Highland Yoga — https://highlandyoga.com',
        citations: [{ type: 'web_search_result_location', url: 'https://highlandyoga.com', title: 'Highland Yoga', cited_text: 'Beginner classes every Sunday.', encrypted_index: 'z' }],
      },
    ],
    usage: { input_tokens: 13000, output_tokens: 700, server_tool_use: { web_search_requests: 1 } },
  } as unknown as Anthropic.Beta.Messages.BetaMessage

  it('sends one basic web search with fallbacks and low effort', async () => {
    let sent: Parameters<CreateMessage>[0] | undefined
    await webSearch('beginner yoga Atlanta', { createMessage: async (params) => ((sent = params), message) })
    expect(sent?.tools).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }])
    expect(sent?.fallbacks).toBe('default')
    expect(sent?.output_config).toEqual({ effort: 'low' })
  })

  it('collects results and citations by URL', async () => {
    const result = await webSearch('beginner yoga Atlanta', { createMessage: async () => message })
    expect(result.hits).toEqual([
      { url: 'https://highlandyoga.com', title: 'Highland Yoga', pageAge: '2 months ago', citedText: ['Beginner classes every Sunday.'] },
      { url: 'https://example.com/best-yoga-atlanta', title: 'Best yoga in Atlanta', pageAge: null, citedText: [] },
    ])
    expect(result).toMatchObject({ searches: 1, stopReason: 'end_turn', usage: { webSearchRequests: 1 } })
  })

  it('treats a search error block as no results instead of crashing', async () => {
    const failed = {
      ...message,
      content: [{ type: 'web_search_tool_result', tool_use_id: 'srv_1', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } }],
    } as unknown as Anthropic.Beta.Messages.BetaMessage
    const result = await webSearch('q', { createMessage: async () => failed })
    expect(result.hits).toEqual([])
    expect(result.searches).toBe(1)
  })
})
