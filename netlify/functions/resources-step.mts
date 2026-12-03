import type { Config, Context } from '@netlify/functions'
import { blobsStore } from '../../agents/cache.ts'
import { RESOURCE_STORE, stepResources, type ResourceServiceDeps } from '../../agents/resources.ts'

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * POST /api/resources/jobs/:jobId/step (plan §5): runs one step of the job.
 *   → 200 { status: "running", progress }   call again
 *   → 200 { status: "done", location, resources, generatedAt, attribution }
 *   → 200 { status: "failed", error }
 *   → 404 unknown or malformed job id
 */
export function createStepHandler(deps: () => ResourceServiceDeps) {
  return async (_req: Request, context: Pick<Context, 'params'>) => {
    const jobId = context.params.jobId ?? ''
    if (!JOB_ID.test(jobId)) return Response.json({ status: 'failed', error: 'not_found' }, { status: 404 })
    try {
      const result = await stepResources(jobId, deps())
      if (!result) return Response.json({ status: 'failed', error: 'not_found' }, { status: 404 })
      return Response.json(result, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      // The store itself failed. The job is unchanged, so the client can simply retry.
      console.error('[resources] step failed:', error instanceof Error ? error.message : error)
      return Response.json({ status: 'running', progress: 'retrying…' }, { status: 503 })
    }
  }
}

export default createStepHandler(() => ({ store: blobsStore(RESOURCE_STORE) }))

export const config: Config = {
  path: '/api/resources/jobs/:jobId/step',
  method: 'POST',
}
