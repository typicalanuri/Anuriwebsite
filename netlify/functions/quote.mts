import type { Config } from '@netlify/functions'
import { blobsStore } from '../../agents/cache.ts'
import { QUOTE_STORE, getDailyQuote, type DailyQuoteDeps } from '../../agents/daily-quote.ts'
import { addDays, isIsoDate, todayIn } from '../../agents/dates.ts'
import { fallbackQuote, themeForDate } from '../../agents/graphs/quotes/nodes.ts'

/**
 * GET /api/quote?date=yyyy-mm-dd → Quote.
 * Only dates within a day of today (US Eastern) are accepted, so visitors in any
 * US time zone get their local day, and nobody can trigger generation for arbitrary dates.
 */
export function createQuoteHandler(deps: () => DailyQuoteDeps, now = () => new Date()) {
  return async (req: Request) => {
    const today = todayIn(undefined, now())
    const date = new URL(req.url).searchParams.get('date') ?? today
    if (!isIsoDate(date) || date < addDays(today, -1) || date > addDays(today, 1)) {
      return Response.json({ error: 'date must be yyyy-mm-dd, within one day of today' }, { status: 400 })
    }
    try {
      const { quote } = await getDailyQuote(date, deps())
      return Response.json(quote, { headers: { 'cache-control': 'public, max-age=300' } })
    } catch (error) {
      // The cache itself failed: still answer with a hand-written quote, uncached.
      console.error('[quote] request failed:', error instanceof Error ? error.message : error)
      return Response.json(fallbackQuote(themeForDate(date), date), { headers: { 'cache-control': 'no-store' } })
    }
  }
}

export default createQuoteHandler(() => ({ store: blobsStore(QUOTE_STORE) }))

export const config: Config = {
  path: '/api/quote',
  method: 'GET',
}
