/**
 * Run the latency spike from your machine:
 *   npm run spike -- [web_search,overpass,nominatim,langchain]
 * Reads settings from .env.local (see .env.example).
 */
import { PROBES, runLatencySpike, type ProbeName } from './latency.ts'

const only = (process.argv[2] ?? '')
  .split(',')
  .filter((name): name is ProbeName => PROBES.includes(name as ProbeName))

const report = await runLatencySpike(only)
console.log(JSON.stringify({ where: 'local', ...report }, null, 2))
