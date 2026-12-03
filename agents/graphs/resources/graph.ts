/**
 * Resource Agent v1 (plan §3.2, Phase 3): a linear graph, one node per step call.
 *
 *   START → plan_search → search ⟲ (one per category) → fetch_sources
 *         → extract ⟲ (one per category) → verify ⟲ (batches) → rank_and_write → END
 *
 * The location is resolved before the job starts (resources.ts), so the cache can be
 * checked first. Phase 4 adds parallel branches, the refine loop and the safety review.
 */
import { END, START, StateGraph } from '@langchain/langgraph'
import { OSM_DATASETS } from '../../data/osm-places/index.ts'
import type { JobCheckpointSaver } from '../../checkpoint.ts'
import type { StepGraph } from '../../jobs.ts'
import type { Rejection, ResourceRequest, ResourceResults, ResolvedPlace } from '../../schemas.ts'
import { fetchPageText } from '../../tools/fetch-page.ts'
import { nominatim } from '../../tools/osm.ts'
import { webSearch } from '../../tools/search.ts'
import { checkUrl } from '../../tools/url-check.ts'
import { claudeResourceModels } from './models.ts'
import { afterExtract, afterSearch, afterVerify, makeResourceNodes, type ResourceDeps } from './nodes.ts'
import { ResourceState, type ResourceStateType, type Usage } from './state.ts'

export function buildResourceGraph(deps: ResourceDeps) {
  const nodes = makeResourceNodes(deps)
  return new StateGraph(ResourceState)
    .addNode('plan_search', nodes.plan_search)
    .addNode('search', nodes.search)
    .addNode('fetch_sources', nodes.fetch_sources)
    .addNode('extract', nodes.extract)
    .addNode('verify', nodes.verify)
    .addNode('rank_and_write', nodes.rank_and_write)
    .addEdge(START, 'plan_search')
    .addEdge('plan_search', 'search')
    .addConditionalEdges('search', afterSearch, ['search', 'fetch_sources'])
    .addEdge('fetch_sources', 'extract')
    .addConditionalEdges('extract', afterExtract, ['extract', 'verify'])
    .addConditionalEdges('verify', afterVerify, ['verify', 'rank_and_write'])
    .addEdge('rank_and_write', END)
}

/** Page fetches and URL checks are capped below the step budget. */
export const STEP_FETCH_TIMEOUT_MS = 4000

export function defaultResourceDeps(): ResourceDeps {
  return {
    search: (query) => webSearch(query),
    fetchPage: (url) => fetchPageText(url, { timeoutMs: STEP_FETCH_TIMEOUT_MS, maxChars: 8000 }),
    checkUrl: (url) => checkUrl(url, { timeoutMs: STEP_FETCH_TIMEOUT_MS }),
    geocodeAddress: (address) => nominatim.geocodeAddress(address),
    osmDatasets: OSM_DATASETS,
    models: claudeResourceModels(),
    now: () => new Date(),
  }
}

export interface ResourceJobInput {
  request: ResourceRequest
  place: ResolvedPlace
  cacheKey: string
}

/** What a finished job holds: the results, plus diagnostics for evals (never sent to users). */
export interface ResourceJobOutput {
  results: ResourceResults
  rejected: Rejection[]
  candidates: number
  usage: Usage
}

export function resourceStepGraph(deps: ResourceDeps = defaultResourceDeps()): StepGraph<ResourceJobInput, ResourceJobOutput> {
  const graph = buildResourceGraph(deps)
  return {
    kind: 'resources',
    compile: (checkpointer: JobCheckpointSaver) => graph.compile({ checkpointer, interruptAfter: '*' }),
    initialState: (input) => ({ request: input.request, place: input.place, progress: 'starting…' }),
    progressOf: (values) => (values as ResourceStateType).progress ?? 'working…',
    resultOf: (values) => {
      const state = values as ResourceStateType
      const resources = state.results ?? []
      const usesOsm = resources.some((r) => r.osmRef)
      const areaId = state.place.launchAreaId
      return {
        results: {
          location: state.place.label,
          resources,
          generatedAt: deps.now().toISOString(),
          attribution: usesOsm && areaId ? (deps.osmDatasets[areaId]?.attribution ?? '© OpenStreetMap contributors') : null,
        },
        rejected: state.rejected,
        candidates: state.candidates.length,
        usage: state.usage,
      }
    },
  }
}
