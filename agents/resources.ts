/**
 * Resource search service (plan §5):
 *   start: resolve the location → cached results, or a job the client steps through
 *   step:  run the job's next node; when it finishes, cache the results
 */
import type { VersionedStore } from './cache.ts'
import { resourceStepGraph, type ResourceJobInput, type ResourceJobOutput } from './graphs/resources/graph.ts'
import type { ResourceDeps } from './graphs/resources/nodes.ts'
import { JOB_TTL_MS, createJob, getJob, stepJob, type JobRecord, type StepGraph } from './jobs.ts'
import { ResourceRequest, ResourceResults, type ResolvedPlace } from './schemas.ts'
import { geohash } from './tools/geo.ts'
import { NotInUsError, nominatim, type Nominatim } from './tools/osm.ts'

export const RESOURCE_STORE = 'resources'
/** Cached results are reused for a week (launch-area prewarming refreshes them, plan §3.6). */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Everyone in the same ~5 km cell with the same options shares results (plan §5). */
export const resourceCacheKey = (place: ResolvedPlace, r: ResourceRequest) =>
  `resources:${geohash(place)}:${[...r.categories].sort().join(',')}:${r.radiusMiles}mi:${r.limitPerCategory}`
const runningJobKey = (cacheKey: string) => `running:${cacheKey}`

export type StartResponse =
  | ({ status: 'done'; cached: true } & ResourceResults)
  | { status: 'running'; jobId: string; progress: string }
  | { status: 'failed'; error: 'invalid_request' | 'not_us' | 'not_found' | 'geocoding_unavailable'; message: string }

export type StepResponse =
  | { status: 'running'; progress: string }
  | ({ status: 'done' } & ResourceResults)
  | { status: 'failed'; error: string }

export interface ResourceServiceDeps {
  store: VersionedStore
  geocoder?: Pick<Nominatim, 'geocode' | 'reverse'>
  /** The graph's tools and models; real ones unless a test or eval passes its own. */
  graph?: StepGraph<ResourceJobInput, ResourceJobOutput>
  graphDeps?: ResourceDeps
  now?: () => number
}

const graphFor = (deps: ResourceServiceDeps) => deps.graph ?? resourceStepGraph(deps.graphDeps)

async function cachedResults(store: VersionedStore, key: string, now: number): Promise<ResourceResults | null> {
  const parsed = ResourceResults.safeParse(await store.get(key))
  if (!parsed.success) return null
  return now - Date.parse(parsed.data.generatedAt) <= CACHE_MAX_AGE_MS ? parsed.data : null
}

export async function startResources(body: unknown, deps: ResourceServiceDeps): Promise<StartResponse> {
  const now = deps.now ?? Date.now
  const parsed = ResourceRequest.safeParse(body)
  if (!parsed.success) return { status: 'failed', error: 'invalid_request', message: parsed.error.issues.map((i) => i.message).join('; ') }
  const request = parsed.data
  const geocoder = deps.geocoder ?? nominatim

  let place: ResolvedPlace | null
  try {
    // Coordinates are rounded inside reverse() before anything else sees them (plan §8).
    place = request.lat !== undefined && request.lng !== undefined ? await geocoder.reverse({ lat: request.lat, lng: request.lng }) : await geocoder.geocode(request.location!)
  } catch (error) {
    if (error instanceof NotInUsError) return { status: 'failed', error: 'not_us', message: 'anuri only covers the US for now.' }
    console.error('[resources] geocoding failed:', (error as Error).message)
    return { status: 'failed', error: 'geocoding_unavailable', message: 'We couldn’t look up that location right now. Please try again.' }
  }
  if (!place) return { status: 'failed', error: 'not_found', message: 'We couldn’t find that place. Try a city and state, or a ZIP code.' }
  // The exact point is no longer needed once the place is resolved: work from the rounded one.
  const { lat: _lat, lng: _lng, ...forJob } = request
  const jobRequest: ResourceRequest = { ...forJob, location: place.label }

  const key = resourceCacheKey(place, jobRequest)
  const cached = await cachedResults(deps.store, key, now())
  if (cached) return { status: 'done', cached: true, ...cached }

  // Join a job already running for the same cache key.
  const running = (await deps.store.get(runningJobKey(key))) as { jobId: string } | null
  if (running) {
    const job = await getJob<ResourceJobInput, ResourceJobOutput>(deps.store, running.jobId)
    if (job && job.status === 'running' && now() - job.createdAt < JOB_TTL_MS) return { status: 'running', jobId: job.id, progress: job.progress }
  }

  const job = await createJob<ResourceJobInput>(deps.store, 'resources', { request: jobRequest, place, cacheKey: key }, `finding wellness places near ${place.label}…`, now())
  await deps.store.set(runningJobKey(key), { jobId: job.id })
  return { status: 'running', jobId: job.id, progress: job.progress }
}

/** Runs the job's next step. Null when there is no such job. */
export async function stepResources(jobId: string, deps: ResourceServiceDeps): Promise<StepResponse | null> {
  const view = await stepJob(deps.store, jobId, graphFor(deps), {
    now: deps.now,
    onDone: async (job: JobRecord<ResourceJobInput, ResourceJobOutput>) => {
      await deps.store.set(job.input.cacheKey, job.result!.results)
      await deps.store.delete(runningJobKey(job.input.cacheKey))
    },
  })
  if (!view) return null
  if (view.status === 'done') return { status: 'done', ...view.result!.results }
  if (view.status === 'failed') return { status: 'failed', error: view.error ?? 'failed' }
  return { status: 'running', progress: view.progress }
}
