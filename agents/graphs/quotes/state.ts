import { Annotation } from '@langchain/langgraph'
import type { Quote } from '../../schemas.ts'

export const QuoteState = Annotation.Root({
  /** yyyy-mm-dd the quote is for. */
  date: Annotation<string>,
  /** Quotes from recent days, to avoid repeats. */
  recent: Annotation<string[]>,
  theme: Annotation<string>,
  /** Latest draft; null when drafting failed. */
  draft: Annotation<string | null>,
  /** Number of drafts written so far. */
  attempts: Annotation<number>,
  /** Why the latest draft was rejected. */
  feedback: Annotation<string[]>,
  passed: Annotation<boolean>,
  quote: Annotation<Quote | null>,
  /** "generated" by Claude, or a hand-written "fallback". */
  source: Annotation<'generated' | 'fallback' | null>,
})

export type QuoteStateType = typeof QuoteState.State
