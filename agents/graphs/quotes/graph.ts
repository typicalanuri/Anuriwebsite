/**
 * Quote Agent (plan §4.2):
 *
 *   START → pick_theme → draft_original → tone_review → accept → END
 *                             ▲               │
 *                             └── one rewrite ┘ → use_fallback → END
 *
 * A failed draft or review goes straight to the hand-written fallback list,
 * so the graph always ends with a quote.
 */
import { END, START, StateGraph } from '@langchain/langgraph'
import type { Quote } from '../../schemas.ts'
import { claudeQuoteModels, type QuoteModels } from './models.ts'
import { afterDraft, afterReview, makeQuoteNodes } from './nodes.ts'
import { QuoteState } from './state.ts'

export function buildQuoteGraph(models: QuoteModels = claudeQuoteModels()) {
  const nodes = makeQuoteNodes(models)
  return new StateGraph(QuoteState)
    .addNode('pick_theme', nodes.pick_theme)
    .addNode('draft_original', nodes.draft_original)
    .addNode('tone_review', nodes.tone_review)
    .addNode('accept', nodes.accept)
    .addNode('use_fallback', nodes.use_fallback)
    .addEdge(START, 'pick_theme')
    .addEdge('pick_theme', 'draft_original')
    .addConditionalEdges('draft_original', afterDraft, ['tone_review', 'use_fallback'])
    .addConditionalEdges('tone_review', afterReview, ['accept', 'draft_original', 'use_fallback'])
    .addEdge('accept', END)
    .addEdge('use_fallback', END)
    .compile()
}

export interface GeneratedQuote {
  quote: Quote
  source: 'generated' | 'fallback'
  attempts: number
}

export async function generateQuote(
  input: { date: string; recent?: string[] },
  models?: QuoteModels,
): Promise<GeneratedQuote> {
  const state = await buildQuoteGraph(models).invoke(
    {
      date: input.date,
      recent: input.recent ?? [],
      theme: '',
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
