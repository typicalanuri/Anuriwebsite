/**
 * The quote library (plan §4.4): real quotes with real authors, each one checked
 * by a person against its original source before it is added to
 * agents/data/quote-library.json. Nothing here is generated or verified by Claude.
 *
 * Scheduling is a fixed function of the date, so every visitor sees the same quote
 * and no history needs storing. Each theme comes up once per rotation
 * (QUOTE_THEMES.length days); on its turn it shows a library quote when one is due,
 * otherwise Claude writes one. No library quote repeats within REPEAT_DAYS.
 */
import { z } from 'zod'
import rawLibrary from '../../data/quote-library.json'
import { QUOTE_THEMES } from '../../data/quote-themes.ts'
import { dayNumber, isIsoDate } from '../../dates.ts'
import type { Quote } from '../../schemas.ts'

/** A library quote is shown at most once in this many days. */
export const REPEAT_DAYS = 90

export const LibraryQuote = z.object({
  /** Short unique slug, e.g. "angelou-rainbow". */
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** The exact words, as they appear in the source. */
  text: z.string().min(1),
  author: z.string().min(1),
  /** Where the words appear: book, speech or interview, with the year. */
  source: z.string().min(1),
  /** A page where the source can be checked, or null for a print-only source. */
  sourceUrl: z.string().url().nullable(),
  theme: z.enum(QUOTE_THEMES),
  /** Who checked the quote against its source. */
  checkedBy: z.string().min(1),
  /** yyyy-mm-dd */
  checkedOn: z.string().refine(isIsoDate, 'must be a yyyy-mm-dd date'),
})
export type LibraryQuote = z.infer<typeof LibraryQuote>

export const QuoteLibrary = z
  .array(LibraryQuote)
  .refine((quotes) => new Set(quotes.map((q) => q.id)).size === quotes.length, 'ids must be unique')
export type QuoteLibrary = z.infer<typeof QuoteLibrary>

function loadLibrary(): QuoteLibrary {
  const parsed = QuoteLibrary.safeParse(rawLibrary)
  if (parsed.success) return parsed.data
  // A bad edit must not take the quote down: run without the library (tests catch this before deploy).
  console.error('[quote] quote-library.json is invalid, running without it:', parsed.error.message)
  return []
}

export const quoteLibrary: QuoteLibrary = loadLibrary()

const mod = (n: number, m: number) => ((n % m) + m) % m

/** The library quote scheduled for a date and its theme, or null when Claude writes the quote that day. */
export function libraryQuoteFor(date: string, theme: string, library: QuoteLibrary = quoteLibrary): LibraryQuote | null {
  const matches = library.filter((q) => q.theme === theme)
  if (!matches.length) return null
  const rotation = QUOTE_THEMES.length
  // This theme's turn number: it comes up once in every block of `rotation` days.
  const turn = Math.floor(dayNumber(date) / rotation)
  // Turns needed between two showings of the same quote.
  const spacing = Math.ceil(REPEAT_DAYS / rotation)
  if (matches.length >= spacing) return matches[mod(turn, matches.length)]
  const slot = mod(turn, spacing)
  return slot < matches.length ? matches[slot] : null
}

export function toQuote(entry: LibraryQuote, date: string): Quote {
  return { kind: 'attributed', text: entry.text, author: entry.author, source: entry.source, theme: entry.theme, date }
}
