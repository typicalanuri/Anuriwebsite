/** Daily quote service: one quote per date, generated once and cached (plan §5, GET /api/quote). */
import type { JsonStore } from './cache.ts'
import { addDays } from './dates.ts'
import { generateQuote, type GeneratedQuote } from './graphs/quotes/graph.ts'
import { Quote } from './schemas.ts'

export const QUOTE_STORE = 'quotes'
const RECENT_DAYS = 7

export const quoteKey = (date: string) => `quote:${date}`

export interface DailyQuoteDeps {
  store: JsonStore
  generate?: (input: { date: string; recent: string[] }) => Promise<GeneratedQuote>
}

async function cachedQuote(store: JsonStore, date: string): Promise<Quote | null> {
  const parsed = Quote.safeParse(await store.get(quoteKey(date)))
  return parsed.success ? parsed.data : null
}

/**
 * The quote for a date: from the cache, or generated and cached.
 * Fallback quotes are cached too, so a Claude outage costs one attempt per day, not one per visitor.
 */
export async function getDailyQuote(date: string, deps: DailyQuoteDeps): Promise<{ quote: Quote; cached: boolean }> {
  const cached = await cachedQuote(deps.store, date)
  if (cached) return { quote: cached, cached: true }

  const previous = await Promise.all(
    Array.from({ length: RECENT_DAYS }, (_, i) => cachedQuote(deps.store, addDays(date, -(i + 1)))),
  )
  const recent = previous.filter((q): q is Quote => q !== null).map((q) => q.text)

  const generated = await (deps.generate ?? generateQuote)({ date, recent })
  console.info(`[quote] ${date}: ${generated.source} after ${generated.attempts} draft(s)`)

  if (!(await deps.store.setIfNew(quoteKey(date), generated.quote))) {
    // Another request finished first; serve its quote so everyone sees the same one.
    const winner = await cachedQuote(deps.store, date)
    if (winner) return { quote: winner, cached: true }
  }
  return { quote: generated.quote, cached: false }
}
