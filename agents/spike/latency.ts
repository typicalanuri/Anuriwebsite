/**
 * Phase 0 spike: how long do the slow external calls take?
 *
 * The step-by-step resource runner (plan §2) assumes each graph node finishes
 * within ~8 s. This measures the calls those nodes depend on, so the budget
 * can be confirmed or adjusted. Delete this folder (and the spike function)
 * once Phase 0 is done.
 */
import OpenAI from 'openai'
import { ChatOpenAI } from '@langchain/openai'
import { agentsConfig, userAgent } from '../config.ts'

export type ProbeName = 'web_search' | 'overpass' | 'nominatim' | 'langchain'
export const PROBES: ProbeName[] = ['web_search', 'overpass', 'nominatim', 'langchain']

export interface ProbeResult {
  probe: ProbeName
  ok: boolean
  ms: number
  detail?: Record<string, unknown>
  error?: string
}

// Downtown Atlanta, the first launch city.
const ATLANTA = { lat: 33.749, lng: -84.388 }

async function time(probe: ProbeName, run: () => Promise<Record<string, unknown>>): Promise<ProbeResult> {
  const started = performance.now()
  try {
    const detail = await run()
    return { probe, ok: true, ms: Math.round(performance.now() - started), detail }
  } catch (err) {
    return {
      probe,
      ok: false,
      ms: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

function requireOpenAI(): string {
  if (!agentsConfig.openaiApiKey) throw new Error('OPENAI_API_KEY is not set')
  return agentsConfig.openaiApiKey
}

const probes: Record<ProbeName, () => Promise<Record<string, unknown>>> = {
  async web_search() {
    const client = new OpenAI({ apiKey: requireOpenAI() })
    const response = await client.responses.create({
      model: agentsConfig.modelSmall,
      tools: [{ type: 'web_search' }],
      input: 'Find 5 yoga or pilates studios in Atlanta, GA that welcome beginners. Give each name and official website.',
    })
    const citations = response.output
      .flatMap((item) => (item.type === 'message' ? item.content : []))
      .flatMap((part) => (part.type === 'output_text' ? part.annotations : []))
      .filter((a) => a.type === 'url_citation')
    return {
      model: agentsConfig.modelSmall,
      citations: citations.length,
      searchCalls: response.output.filter((item) => item.type === 'web_search_call').length,
      usage: response.usage,
    }
  },

  async overpass() {
    const radiusM = 16000 // ~10 miles
    const query = `[out:json][timeout:8];
(
  nwr(around:${radiusM},${ATLANTA.lat},${ATLANTA.lng})["sport"~"yoga|pilates"];
  nwr(around:${radiusM},${ATLANTA.lat},${ATLANTA.lng})["leisure"="fitness_centre"];
);
out center tags 100;`
    const res = await fetch(agentsConfig.overpassUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': userAgent() },
      body: new URLSearchParams({ data: query }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`)
    const json = (await res.json()) as { elements: unknown[] }
    return { elements: json.elements.length }
  },

  async nominatim() {
    if (!agentsConfig.osmContactEmail) {
      throw new Error('OSM_CONTACT_EMAIL is not set (required by the Nominatim usage policy)')
    }
    const url = new URL('/search', agentsConfig.nominatimUrl)
    url.search = new URLSearchParams({ q: 'Atlanta, GA', format: 'jsonv2', countrycodes: 'us', limit: '1' }).toString()
    const res = await fetch(url, { headers: { 'User-Agent': userAgent() }, signal: AbortSignal.timeout(5_000) })
    if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`)
    const [hit] = (await res.json()) as { display_name: string }[]
    return { found: hit?.display_name ?? null }
  },

  // Also produces a LangSmith trace when LANGSMITH_TRACING=true.
  async langchain() {
    const model = new ChatOpenAI({ model: agentsConfig.modelSmall, apiKey: requireOpenAI() })
    const reply = await model.invoke('Reply with exactly: ok', { runName: 'phase0-spike' })
    return { reply: String(reply.content).slice(0, 20), tracing: agentsConfig.langsmithTracing }
  },
}

/** Runs the chosen probes in parallel and reports each one's time. */
export async function runLatencySpike(only?: ProbeName[]) {
  const selected = only?.length ? only : PROBES
  const started = performance.now()
  const results = await Promise.all(selected.map((name) => time(name, probes[name])))
  return { totalMs: Math.round(performance.now() - started), results }
}
