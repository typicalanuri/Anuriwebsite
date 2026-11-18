/**
 * Phase 0 spike endpoints. Return 404 unless SPIKE_ENABLED=true. Delete after Phase 0.
 *
 *   GET /api/spike/latency                     free probes only
 *   GET /api/spike/latency?only=web_search_basic,langchain   named probes (paid ones cost credits)
 *   GET /api/spike/latency?wait=25             free: waits 25 s, to find the function time limit
 */
import type { Config } from '@netlify/functions'
import { agentsConfig } from '../../agents/config.ts'
import { PROBES, runLatencySpike, type ProbeName } from '../../agents/spike/latency.ts'

const MAX_WAIT_SECONDS = 60

export default async (req: Request) => {
  if (!agentsConfig.spikeEnabled) return new Response('Not found', { status: 404 })
  const params = new URL(req.url).searchParams

  const wait = Number(params.get('wait'))
  if (wait > 0) {
    // If the response never arrives, the platform cut the function off before `wait` seconds.
    const seconds = Math.min(wait, MAX_WAIT_SECONDS)
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    return Response.json({ where: 'netlify-function', waitedSeconds: seconds })
  }

  const only = (params.get('only') ?? '')
    .split(',')
    .filter((name): name is ProbeName => PROBES.includes(name as ProbeName))

  const report = await runLatencySpike(only)
  return Response.json({ where: 'netlify-function', ...report })
}

export const config: Config = {
  path: '/api/spike/latency',
  method: 'GET',
}
