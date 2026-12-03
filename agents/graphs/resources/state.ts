import { Annotation } from '@langchain/langgraph'
import type { Category, Rejection, Resource, ResourceRequest, ResolvedPlace } from '../../schemas.ts'
import type { PageLink } from '../../tools/fetch-page.ts'
import type { Candidate } from './verify.ts'

export interface CategorizedHit {
  kind: Category
  url: string
  title: string | null
  citedText: string[]
}

export interface StoredPage {
  kind: Category
  url: string
  title: string | null
  text: string
  links: PageLink[]
  publishedTime: string | null
}

export interface Usage {
  webSearches: number
  claudeCalls: number
  inputTokens: number
  outputTokens: number
}

export const NO_USAGE: Usage = { webSearches: 0, claudeCalls: 0, inputTokens: 0, outputTokens: 0 }

const append = <T>() => Annotation<T[]>({ reducer: (a, b) => a.concat(b), default: () => [] })

/**
 * Checkpointed after every node (one node per step), so it's kept small:
 * page text is capped when fetched.
 */
export const ResourceState = Annotation.Root({
  request: Annotation<ResourceRequest>,
  place: Annotation<ResolvedPlace>,
  queries: Annotation<Partial<Record<Category, string>>>,
  /** Categories searched / extracted so far, in request order (one per step). */
  searched: Annotation<number>,
  extracted: Annotation<number>,
  hits: append<CategorizedHit>(),
  /** Claude's summary per category from web search. Untrusted web content. */
  summaries: Annotation<Partial<Record<Category, string>>>({ reducer: (a, b) => ({ ...a, ...b }), default: () => ({}) }),
  pages: append<StoredPage>(),
  candidates: append<Candidate>(),
  /** Candidates verified so far (verification runs in batches, one per step). */
  verifiedUpTo: Annotation<number>,
  verified: append<Resource>(),
  rejected: append<Rejection>(),
  results: Annotation<Resource[] | null>,
  usage: Annotation<Usage>({
    reducer: (a, b) => ({
      webSearches: a.webSearches + b.webSearches,
      claudeCalls: a.claudeCalls + b.claudeCalls,
      inputTokens: a.inputTokens + b.inputTokens,
      outputTokens: a.outputTokens + b.outputTokens,
    }),
    default: () => NO_USAGE,
  }),
  /** The status line shown in the UI. */
  progress: Annotation<string>,
})

export type ResourceStateType = typeof ResourceState.State
