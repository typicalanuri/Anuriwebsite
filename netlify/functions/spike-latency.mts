/**
 * Phase 0 spike endpoint: GET /api/spike/latency[?only=web_search,overpass]
 * Returns 404 unless SPIKE_ENABLED=true. Delete after Phase 0.
 */
import type { Config } from '@netlify/functions'
import { agentsConfig } from '../../agents/config.ts'
import { PROBES, runLatencySpike, type ProbeName } from '../../agents/spike/latency.ts'

export default async (req: Request) => {
  if (!agentsConfig.spikeEnabled) return new Response('Not found', { status: 404 })

  const only = (new URL(req.url).searchParams.get('only') ?? '')
    .split(',')
    .filter((name): name is ProbeName => PROBES.includes(name as ProbeName))

  const report = await runLatencySpike(only)
  return Response.json({ where: 'netlify-function', ...report })
}

export const config: Config = {
  path: '/api/spike/latency',
  method: 'GET',
}
