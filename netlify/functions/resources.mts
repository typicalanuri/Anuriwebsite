import type { Config } from '@netlify/functions'
import { blobsStore } from '../../agents/cache.ts'
import { RESOURCE_STORE, startResources, type ResourceServiceDeps } from '../../agents/resources.ts'

/**
 * POST /api/resources (plan §5)
 *   → 200 { status: "done", location, resources, generatedAt, attribution, cached }   cache hit
 *   → 202 { status: "running", jobId, progress }       the client then steps the job
 *   → 400 / 422 / 503 { status: "failed", error, message }
 */
const FAILURE_STATUS = { invalid_request: 400, not_us: 422, not_found: 422, geocoding_unavailable: 503 } as const

export function createResourcesHandler(deps: () => ResourceServiceDeps) {
  return async (req: Request) => {
    let body: unknown
    try {
      body = await req.json()
    } catch {
      return Response.json({ status: 'failed', error: 'invalid_request', message: 'Send a JSON body.' }, { status: 400 })
    }
    try {
      const result = await startResources(body, deps())
      const status = result.status === 'done' ? 200 : result.status === 'running' ? 202 : FAILURE_STATUS[result.error]
      return Response.json(result, { status, headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      console.error('[resources] start failed:', error instanceof Error ? error.message : error)
      return Response.json({ status: 'failed', error: 'unavailable', message: 'Resource search is unavailable right now.' }, { status: 503 })
    }
  }
}

export default createResourcesHandler(() => ({ store: blobsStore(RESOURCE_STORE) }))

export const config: Config = {
  path: '/api/resources',
  method: 'POST',
}
