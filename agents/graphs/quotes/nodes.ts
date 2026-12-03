import fallbackQuotes from '../../data/fallback-quotes.json'
import { QUOTE_THEMES } from '../../data/quote-themes.ts'
import { dayNumber } from '../../dates.ts'
import type { Quote } from '../../schemas.ts'
import { checkQuoteText, normalizeQuote } from './checks.ts'
import { libraryQuoteFor, quoteLibrary, toQuote, type QuoteLibrary } from './library.ts'
import type { QuoteModels } from './models.ts'
import type { QuoteStateType } from './state.ts'

/** One first draft plus one rewrite, then the fallback list (plan §4.2). */
export const MAX_DRAFTS = 2

const mod = (n: number, m: number) => ((n % m) + m) % m

/** The day's theme: a fixed rotation by date, the same for every user. */
export function themeForDate(date: string): string {
  return QUOTE_THEMES[mod(dayNumber(date), QUOTE_THEMES.length)]
}

/** A hand-written quote for the theme (or, failing that, one picked by date). */
export function fallbackQuote(theme: string, date: string): Quote {
  const match = fallbackQuotes.find((q) => q.theme === theme) ?? fallbackQuotes[mod(dayNumber(date), fallbackQuotes.length)]
  return { text: match.text, kind: 'unattributed', theme, date }
}

/**
 * The day's quote without calling Claude: the scheduled library quote, or a fallback.
 * Used when the cache is down, so it matches what the graph would have shown on library days.
 */
export function offlineQuote(date: string, library: QuoteLibrary = quoteLibrary): Quote {
  const theme = themeForDate(date)
  const entry = libraryQuoteFor(date, theme, library)
  return entry ? toQuote(entry, date) : fallbackQuote(theme, date)
}

type Update = Partial<QuoteStateType>

export function makeQuoteNodes(models: QuoteModels, library: QuoteLibrary = quoteLibrary) {
  return {
    pick_theme: (state: QuoteStateType): Update => {
      const theme = themeForDate(state.date)
      return { theme, libraryQuote: libraryQuoteFor(state.date, theme, library) }
    },

    use_library: (state: QuoteStateType): Update => ({ quote: toQuote(state.libraryQuote!, state.date), source: 'library' }),

    draft_quote: async (state: QuoteStateType): Promise<Update> => {
      const attempts = state.attempts + 1
      try {
        const text = normalizeQuote(await models.draft({ theme: state.theme, recent: state.recent, feedback: state.feedback }))
        return { draft: text, attempts }
      } catch (error) {
        console.error('[quote] draft failed:', error instanceof Error ? error.message : error)
        return { draft: null, attempts }
      }
    },

    tone_review: async (state: QuoteStateType): Promise<Update> => {
      const text = state.draft ?? ''
      const problems = checkQuoteText(text, state.recent)
      // Rule failures are clear-cut: skip the paid review.
      if (problems.length) return { passed: false, feedback: problems }
      try {
        const verdict = await models.review({ text, theme: state.theme })
        return { passed: verdict.pass, feedback: verdict.pass ? [] : verdict.reasons }
      } catch (error) {
        // An unreviewed quote is never published.
        console.error('[quote] tone review failed:', error instanceof Error ? error.message : error)
        return { passed: false, feedback: ['review unavailable'], attempts: MAX_DRAFTS }
      }
    },

    accept: (state: QuoteStateType): Update => ({
      quote: { text: state.draft!, kind: 'unattributed', theme: state.theme, date: state.date },
      source: 'generated',
    }),

    use_fallback: (state: QuoteStateType): Update => ({ quote: fallbackQuote(state.theme, state.date), source: 'fallback' }),
  }
}

export const afterTheme = (state: QuoteStateType) => (state.libraryQuote ? 'use_library' : 'draft_quote')

export const afterDraft = (state: QuoteStateType) => (state.draft === null ? 'use_fallback' : 'tone_review')

export const afterReview = (state: QuoteStateType) => {
  if (state.passed) return 'accept'
  return state.attempts < MAX_DRAFTS ? 'draft_quote' : 'use_fallback'
}
