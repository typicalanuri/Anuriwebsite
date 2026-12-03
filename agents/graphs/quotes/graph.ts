/**
 * Quote Agent (plan §4.2):
 *
 *   START → pick_theme ─┬─ library quote due → use_library → END
 *                       └─ draft_quote → tone_review → accept → END
 *                               ▲               │
 *                               └── one rewrite ┘ → use_fallback → END
 *
 * Library quotes are real, hand-checked quotes (library.ts) and need no Claude call.
 * A failed draft or review goes straight to the hand-written fallback list,
 * so the graph always ends with a quote.
 */
import { END, START, StateGraph } from '@langchain/langgraph'
import type { Quote } from '../../schemas.ts'
import { claudeQuoteModels, type QuoteModels } from './models.ts'
import type { QuoteLibrary } from './library.ts'
import { afterDraft, afterReview, afterTheme, makeQuoteNodes } from './nodes.ts'
import { QuoteState, type QuoteSource } from './state.ts'

export function buildQuoteGraph(models: QuoteModels = claudeQuoteModels(), library?: QuoteLibrary) {
  const nodes = makeQuoteNodes(models, library)
  return new StateGraph(QuoteState)
    .addNode('pick_theme', nodes.pick_theme)
    .addNode('use_library', nodes.use_library)
    .addNode('draft_quote', nodes.draft_quote)
    .addNode('tone_review', nodes.tone_review)
    .addNode('accept', nodes.accept)
    .addNode('use_fallback', nodes.use_fallback)
    .addEdge(START, 'pick_theme')
    .addConditionalEdges('pick_theme', afterTheme, ['use_library', 'draft_quote'])
    .addConditionalEdges('draft_quote', afterDraft, ['tone_review', 'use_fallback'])
    .addConditionalEdges('tone_review', afterReview, ['accept', 'draft_quote', 'use_fallback'])
    .addEdge('use_library', END)
    .addEdge('accept', END)
    .addEdge('use_fallback', END)
    .compile()
}

export interface GeneratedQuote {
  quote: Quote
  source: QuoteSource
  /** Drafts Claude wrote; 0 on library days. */
  attempts: number
}

export async function generateQuote(
  input: { date: string; recent?: string[] },
  models?: QuoteModels,
  library?: QuoteLibrary,
): Promise<GeneratedQuote> {
  const state = await buildQuoteGraph(models, library).invoke(
    {
      date: input.date,
      recent: input.recent ?? [],
      theme: '',
      libraryQuote: null,
      draft: null,
      attempts: 0,
      feedback: [],
      passed: false,
      quote: null,
      source: null,
    },
    { runName: 'quote-agent', tags: ['quotes'] },
  )
  return { quote: state.quote!, source: state.source!, attempts: state.attempts }
}
