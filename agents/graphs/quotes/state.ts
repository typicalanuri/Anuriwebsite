import { Annotation } from '@langchain/langgraph'
import type { Quote } from '../../schemas.ts'
import type { LibraryQuote } from './library.ts'

/** "library" (hand-checked real quote), "generated" by Claude, or a hand-written "fallback". */
export type QuoteSource = 'library' | 'generated' | 'fallback'

export const QuoteState = Annotation.Root({
  /** yyyy-mm-dd the quote is for. */
  date: Annotation<string>,
  /** Quotes from recent days, to avoid repeats. */
  recent: Annotation<string[]>,
  theme: Annotation<string>,
  /** The library quote scheduled for today, or null when Claude writes the quote. */
  libraryQuote: Annotation<LibraryQuote | null>,
  /** Latest draft; null when drafting failed. */
  draft: Annotation<string | null>,
  /** Number of drafts written so far. */
  attempts: Annotation<number>,
  /** Why the latest draft was rejected. */
  feedback: Annotation<string[]>,
  passed: Annotation<boolean>,
  quote: Annotation<Quote | null>,
  source: Annotation<QuoteSource | null>,
})

export type QuoteStateType = typeof QuoteState.State
