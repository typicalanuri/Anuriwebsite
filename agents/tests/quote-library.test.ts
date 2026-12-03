import { describe, expect, it, vi } from 'vitest'
import rawLibrary from '../data/quote-library.json'
import { QUOTE_THEMES } from '../data/quote-themes.ts'
import { addDays, dayNumber } from '../dates.ts'
import { checkQuoteText } from '../graphs/quotes/checks.ts'
import { generateQuote } from '../graphs/quotes/graph.ts'
import { LibraryQuote, QuoteLibrary, REPEAT_DAYS, libraryQuoteFor } from '../graphs/quotes/library.ts'
import type { QuoteModels } from '../graphs/quotes/models.ts'
import { offlineQuote, themeForDate } from '../graphs/quotes/nodes.ts'
import { Quote } from '../schemas.ts'

const THEME = 'rest'

const entry = (id: string, theme: string = THEME): LibraryQuote => ({
  id,
  text: `Words of ${id}.`,
  author: 'A. Author',
  source: 'A Book (1990)',
  sourceUrl: null,
  theme: theme as LibraryQuote['theme'],
  checkedBy: 'tester',
  checkedOn: '2026-12-01',
})

/** Every date over `days` days, with the library quote shown on it (if any). */
function schedule(library: QuoteLibrary, days = 730, start = '2026-01-01') {
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(start, i)
    return { date, theme: themeForDate(date), quote: libraryQuoteFor(date, themeForDate(date), library) }
  })
}

/** Smallest gap in days between two showings of the same library quote. */
function minRepeatGap(days: ReturnType<typeof schedule>): number {
  const last = new Map<string, string>()
  let gap = Infinity
  for (const { date, quote } of days) {
    if (!quote) continue
    const previous = last.get(quote.id)
    if (previous) gap = Math.min(gap, dayNumber(date) - dayNumber(previous))
    last.set(quote.id, date)
  }
  return gap
}

describe('quote library data file', () => {
  it('is valid: every entry has an author, a source, a theme and who checked it', () => {
    expect(() => QuoteLibrary.parse(rawLibrary)).not.toThrow()
  })

  it('has quotes that pass the tone rules and are not listed twice', () => {
    const library = QuoteLibrary.parse(rawLibrary)
    for (const q of library) expect(checkQuoteText(q.text), q.id).toEqual([])
    const texts = library.map((q) => q.text.toLowerCase())
    expect(new Set(texts).size).toBe(texts.length)
  })

  it('rejects entries missing a check, with an unknown theme, or with duplicate ids', () => {
    expect(QuoteLibrary.safeParse([{ ...entry('a'), checkedBy: '' }]).success).toBe(false)
    expect(QuoteLibrary.safeParse([{ ...entry('a'), theme: 'vibes' }]).success).toBe(false)
    expect(QuoteLibrary.safeParse([{ ...entry('a'), checkedOn: '2026-02-30' }]).success).toBe(false)
    expect(QuoteLibrary.safeParse([entry('a'), entry('a')]).success).toBe(false)
  })
})

describe('library scheduling', () => {
  it('shows nothing when the theme has no library quotes', () => {
    expect(schedule([entry('a', 'sleep')]).filter((d) => d.theme === THEME).every((d) => d.quote === null)).toBe(true)
  })

  it('only shows a quote on its own theme’s days', () => {
    for (const d of schedule([entry('a'), entry('b', 'sleep')])) if (d.quote) expect(d.quote.theme).toBe(d.theme)
  })

  it(`never repeats a quote within ${REPEAT_DAYS} days, with few or many quotes`, () => {
    for (const size of [1, 3, 7, 12]) {
      const library = Array.from({ length: size }, (_, i) => entry(`q${i}`))
      const days = schedule(library)
      expect(minRepeatGap(days), `${size} quotes`).toBeGreaterThanOrEqual(REPEAT_DAYS)
      // Every quote gets shown.
      expect(new Set(days.map((d) => d.quote?.id).filter(Boolean)).size).toBe(size)
    }
  })

  it('fills every turn of the theme once there are enough quotes', () => {
    const library = Array.from({ length: Math.ceil(REPEAT_DAYS / QUOTE_THEMES.length) }, (_, i) => entry(`q${i}`))
    expect(schedule(library).filter((d) => d.theme === THEME).every((d) => d.quote !== null)).toBe(true)
  })
})

describe('quote graph with the library', () => {
  const library = [entry('a')]
  const libraryDay = schedule(library).find((d) => d.quote)!.date
  const writtenDay = schedule(library).find((d) => d.theme === THEME && !d.quote)!.date

  const models: QuoteModels = {
    draft: vi.fn(async () => 'Notice what your body tells you today, without rushing to fix it.'),
    review: vi.fn(async () => ({ pass: true, reasons: [] })),
  }

  it('shows the library quote with its author and source, without calling Claude', async () => {
    const result = await generateQuote({ date: libraryDay }, models, library)
    expect(result).toMatchObject({ source: 'library', attempts: 0 })
    expect(Quote.parse(result.quote)).toEqual({
      kind: 'attributed',
      text: 'Words of a.',
      author: 'A. Author',
      source: 'A Book (1990)',
      theme: THEME,
      date: libraryDay,
    })
    expect(models.draft).not.toHaveBeenCalled()
  })

  it('has Claude write the quote, with no author, on the theme’s other days', async () => {
    const result = await generateQuote({ date: writtenDay }, models, library)
    expect(result.source).toBe('generated')
    expect(result.quote.kind).toBe('unattributed')
    expect(result.quote).not.toHaveProperty('author')
  })

  it('serves the same library quote when the cache is down', () => {
    expect(offlineQuote(libraryDay, library)).toMatchObject({ kind: 'attributed', author: 'A. Author' })
    expect(offlineQuote(writtenDay, library)).toMatchObject({ kind: 'unattributed' })
    expect(offlineQuote(writtenDay, library)).not.toHaveProperty('author')
  })
})
