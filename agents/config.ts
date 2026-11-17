/**
 * Server-only settings for the agent functions. Never import this from src/:
 * these values come from Netlify environment variables, not VITE_* vars.
 */
const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

export const agentsConfig = {
  /**
   * Claude API key. Read from CLAUDE_API_KEY and passed to the Anthropic client
   * explicitly (the SDK would otherwise look for ANTHROPIC_API_KEY).
   */
  claudeApiKey: env('CLAUDE_API_KEY'),
  /** Faster model for search, extraction and notes. */
  modelFast: env('CLAUDE_MODEL_FAST') ?? 'claude-sonnet-5-5',
  /** Most capable model, used for drafting quotes. */
  modelQuote: env('CLAUDE_MODEL_QUOTE') ?? 'claude-opus-5-5',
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
