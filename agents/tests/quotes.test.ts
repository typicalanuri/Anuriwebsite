import { describe, expect, it, vi } from 'vitest'
import { createQuoteHandler } from '../../netlify/functions/quote.mts'
import { memoryStore } from '../cache.ts'
import { getDailyQuote, quoteKey } from '../daily-quote.ts'
import fallbackQuotes from '../data/fallback-quotes.json'
import { QUOTE_THEMES } from '../data/quote-themes.ts'
import { addDays, isIsoDate, todayIn } from '../dates.ts'
import { checkQuoteText, MAX_QUOTE_WORDS, normalizeQuote } from '../graphs/quotes/checks.ts'
import { generateQuote } from '../graphs/quotes/graph.ts'
import type { QuoteModels } from '../graphs/quotes/models.ts'
import { offlineQuote, themeForDate } from '../graphs/quotes/nodes.ts'
import { Quote } from '../schemas.ts'

const GOOD = 'Ten minutes of morning light is a small promise you can keep before the day asks anything of you.'

/** Fake models: drafts are returned in order; the review passes unless the text is listed in `reject`. */
function fakeModels(drafts: (string | Error)[], reject: string[] = []) {
  const calls = { draft: [] as Parameters<QuoteModels['draft']>[0][], review: 0 }
  const models: QuoteModels = {
    draft: vi.fn(async (input) => {
      calls.draft.push(input)
      const next = drafts.shift()
      if (next === undefined || next instanceof Error) throw next ?? new Error('no more drafts')
      return next
    }),
    review: vi.fn(async ({ text }) => {
      calls.review++
      return reject.includes(text) ? { pass: false, reasons: ['preachy'] } : { pass: true, reasons: [] }
    }),
  }
  return { models, calls }
}

describe('dates', () => {
  it('validates dates and computes today in US Eastern', () => {
    expect(isIsoDate('2026-11-17')).toBe(true)
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('17/11/2026')).toBe(false)
    // 03:00 UTC on Nov 18 is still Nov 17 in New York.
    expect(todayIn(undefined, new Date('2026-11-18T03:00:00Z'))).toBe('2026-11-17')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('tone checks', () => {
  it('passes a good quote and strips wrapping quotation marks', () => {
    expect(normalizeQuote(`  “${GOOD}”  `)).toBe(GOOD)
    expect(checkQuoteText(GOOD)).toEqual([])
  })

  it('rejects diet claims, hustle, clichés, length, attributions and repeats', () => {
    expect(checkQuoteText('A morning walk helps you burn fat.')).toContain('diet claim ("burn fat")')
    expect(checkQuoteText('No excuses: rise and grind.').join()).toMatch(/hustle/)
    expect(checkQuoteText('You got this.').join()).toMatch(/cliché/)
    expect(checkQuoteText('word '.repeat(MAX_QUOTE_WORDS + 1).trim()).join()).toMatch(/too long/)
    expect(checkQuoteText('Rest is a practice. — Maya Angelou')).toContain('includes an attribution')
    expect(checkQuoteText(GOOD, [GOOD])).toContain('repeats a recent quote')
    expect(checkQuoteText('Feel the light ✨')).toContain('emoji')
  })

  it('has a hand-written fallback for every theme, and each passes the checks', () => {
    for (const theme of QUOTE_THEMES) expect(fallbackQuotes.some((q) => q.theme === theme)).toBe(true)
    for (const q of fallbackQuotes) expect(checkQuoteText(q.text), q.text).toEqual([])
  })

  it('rotates themes by date, the same for everyone', () => {
    expect(themeForDate('2026-11-17')).toBe(themeForDate('2026-11-17'))
    expect(themeForDate('2026-11-18')).not.toBe(themeForDate('2026-11-17'))
    expect(themeForDate(addDays('2026-11-17', QUOTE_THEMES.length))).toBe(themeForDate('2026-11-17'))
  })
})

describe('quote graph', () => {
  it('accepts a good first draft', async () => {
    const { models, calls } = fakeModels([`"${GOOD}"`])
    const result = await generateQuote({ date: '2026-11-17' }, models, [])
    expect(result).toMatchObject({ source: 'generated', attempts: 1 })
    expect(Quote.parse(result.quote)).toEqual({ text: GOOD, kind: 'unattributed', theme: themeForDate('2026-11-17'), date: '2026-11-17' })
    expect(calls.review).toBe(1)
  })

  it('rewrites once with the rejection reasons, without paying for a review of a rule failure', async () => {
    const { models, calls } = fakeModels(['Detox your mind with sunlight.', GOOD])
    const result = await generateQuote({ date: '2026-11-17', recent: ['Yesterday’s quote.'] }, models, [])
    expect(result).toMatchObject({ source: 'generated', attempts: 2 })
    expect(calls.review).toBe(1)
    expect(calls.draft[1].feedback.join()).toMatch(/detox/)
    expect(calls.draft[0].recent).toEqual(['Yesterday’s quote.'])
  })

  it('falls back after two rejected drafts', async () => {
    const preachy = 'You should always choose the light.'
    const { models } = fakeModels([preachy, preachy], [preachy])
    const result = await generateQuote({ date: '2026-11-17' }, models, [])
    expect(result.source).toBe('fallback')
    expect(result.quote.theme).toBe(themeForDate('2026-11-17'))
    expect(fallbackQuotes.map((q) => q.text)).toContain(result.quote.text)
  })

  it('falls back when Claude is unavailable', async () => {
    const { models } = fakeModels([new Error('overloaded')])
    expect((await generateQuote({ date: '2026-11-17' }, models, [])).source).toBe('fallback')
  })

  it('never publishes a draft the review could not check', async () => {
    const { models } = fakeModels([GOOD])
    models.review = async () => {
      throw new Error('timeout')
    }
    expect((await generateQuote({ date: '2026-11-17' }, models, [])).source).toBe('fallback')
  })
})

describe('daily quote service', () => {
  const quote = (date: string, text = GOOD): Quote => ({ text, kind: 'unattributed', theme: themeForDate(date), date })

  it('generates once, caches, and passes recent quotes', async () => {
    const store = memoryStore({ [quoteKey('2026-11-16')]: quote('2026-11-16', 'Yesterday.') })
    const generate = vi.fn(async ({ date }: { date: string; recent: string[] }) => ({ quote: quote(date), source: 'generated' as const, attempts: 1 }))

    expect(await getDailyQuote('2026-11-17', { store, generate })).toMatchObject({ cached: false })
    expect(await getDailyQuote('2026-11-17', { store, generate })).toMatchObject({ cached: true, quote: { text: GOOD } })
    expect(generate).toHaveBeenCalledTimes(1)
    expect(generate.mock.calls[0][0].recent).toEqual(['Yesterday.'])
  })

  it('serves the first-written quote when two requests race', async () => {
    const store = memoryStore()
    const generate = async ({ date }: { date: string }) => {
      // Someone else writes while this request is generating.
      await store.setIfNew(quoteKey(date), quote(date, 'First.'))
      return { quote: quote(date, 'Second.'), source: 'generated' as const, attempts: 1 }
    }
    expect((await getDailyQuote('2026-11-17', { store, generate })).quote.text).toBe('First.')
  })
})

describe('GET /api/quote', () => {
  const now = () => new Date('2026-11-17T15:00:00Z')
  const handlerWith = (store = memoryStore()) =>
    createQuoteHandler(() => ({ store, generate: async ({ date }) => ({ quote: { text: GOOD, kind: 'unattributed', theme: themeForDate(date), date }, source: 'generated', attempts: 1 }) }), now)

  it('returns today’s quote by default', async () => {
    const res = await handlerWith()(new Request('http://localhost/api/quote'))
    expect(res.status).toBe(200)
    expect(Quote.parse(await res.json()).date).toBe('2026-11-17')
  })

  it('accepts yesterday and tomorrow, rejects other dates', async () => {
    const handler = handlerWith()
    expect((await handler(new Request('http://localhost/api/quote?date=2026-11-18'))).status).toBe(200)
    expect((await handler(new Request('http://localhost/api/quote?date=2026-11-16'))).status).toBe(200)
    expect((await handler(new Request('http://localhost/api/quote?date=2026-11-25'))).status).toBe(400)
    expect((await handler(new Request('http://localhost/api/quote?date=nope'))).status).toBe(400)
  })

  it('still answers with the day’s quote when the cache fails', async () => {
    const broken = { get: async () => { throw new Error('blobs down') }, setIfNew: async () => false }
    const res = await createQuoteHandler(() => ({ store: broken }), now)(new Request('http://localhost/api/quote'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(offlineQuote('2026-11-17'))
  })
})
