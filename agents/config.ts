/**
 * Server-only settings for the agent functions. Never import this from src/:
 * these values come from Netlify environment variables, not VITE_* vars.
 */
const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

export const agentsConfig = {
  openaiApiKey: env('OPENAI_API_KEY'),
  /** Small, cheap model for extraction, notes and web search. */
  modelSmall: env('OPENAI_MODEL_SMALL') ?? 'gpt-5-mini',
  /** Stronger model, used only for drafting quotes. */
  modelQuote: env('OPENAI_MODEL_QUOTE') ?? 'gpt-5',
  nominatimUrl: env('NOMINATIM_URL') ?? 'https://nominatim.openstreetmap.org',
  overpassUrl: env('OVERPASS_URL') ?? 'https://overpass-api.de/api/interpreter',
  /** Required by the Nominatim usage policy (sent in the User-Agent). */
  osmContactEmail: env('OSM_CONTACT_EMAIL'),
  langsmithTracing: env('LANGSMITH_TRACING') === 'true',
  /** Enables the Phase 0 latency spike endpoint. Remove with the spike. */
  spikeEnabled: env('SPIKE_ENABLED') === 'true',
}

export const userAgent = () =>
  `anuri-agents/0.1 (${agentsConfig.osmContactEmail ?? 'contact email not configured'})`
