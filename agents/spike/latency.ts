/**
 * Phase 0 spike: how long do the slow external calls take?
 *
 * The step-by-step resource runner (plan §2) assumes each graph node finishes
 * within ~8 s. This measures the calls those nodes depend on, so the budget
 * can be confirmed or adjusted. Delete this folder (and the spike function)
 * once Phase 0 is done.
 */
import Anthropic from '@anthropic-ai/sdk'
import { ChatAnthropic } from '@langchain/anthropic'
import { agentsConfig, userAgent } from '../config.ts'

export type ProbeName = 'web_search' | 'web_search_basic' | 'overpass' | 'nominatim' | 'langchain'
export const PROBES: ProbeName[] = ['web_search', 'web_search_basic', 'overpass', 'nominatim', 'langchain']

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

function requireClaudeKey(): string {
  if (!agentsConfig.claudeApiKey) throw new Error('CLAUDE_API_KEY is not set')
  return agentsConfig.claudeApiKey
}

const SEARCH_PROMPT =
  'Find 5 yoga or pilates studios in Atlanta, GA that welcome beginners. Give each name and official website.'

/**
 * One Claude request with the server-side web search tool, as the resource
 * graph's `search` node will make it. Claude runs the searches on Anthropic's
 * servers and returns results plus cited text in the same response.
 */
async function claudeWebSearch(tool: 'web_search_20260209' | 'web_search_20250305') {
  const client = new Anthropic({ apiKey: requireClaudeKey() })
  const response = await client.beta.messages.create({
    model: agentsConfig.modelFast,
    max_tokens: 16000,
    // Keep steps short: low effort means fewer, more consolidated tool calls.
    output_config: { effort: 'low' },
    // On a safety decline, the API re-runs the request on a fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    tools: [{ type: tool, name: 'web_search', max_uses: 3 }],
    messages: [{ role: 'user', content: SEARCH_PROMPT }],
  })

  // Server-tool errors arrive as a result block whose content is an error object, not a list.
  const searchResults = response.content.filter((block) => block.type === 'web_search_tool_result')
  const searchErrors = searchResults.filter((block) => !Array.isArray(block.content)).length
  const citations = response.content
    .flatMap((block) => (block.type === 'text' ? (block.citations ?? []) : []))
    .filter((citation) => citation.type === 'web_search_result_location')

  return {
    model: response.model,
    tool,
    stopReason: response.stop_reason,
    searches: searchResults.length,
    searchErrors,
    citedUrls: new Set(citations.map((citation) => citation.url)).size,
    usage: {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      webSearchRequests: response.usage.server_tool_use?.web_search_requests ?? 0,
    },
  }
}

const probes: Record<ProbeName, () => Promise<Record<string, unknown>>> = {
  /** Current web search tool (dynamic filtering of results before they reach the model). */
  web_search: () => claudeWebSearch('web_search_20260209'),
  /** Basic web search tool, timed for comparison: may be faster per step. */
  web_search_basic: () => claudeWebSearch('web_search_20250305'),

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
    const model = new ChatAnthropic({ model: agentsConfig.modelFast, apiKey: requireClaudeKey(), maxTokens: 1024 })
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
