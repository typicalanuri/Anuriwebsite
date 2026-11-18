import type { Config } from '@netlify/functions'
import { blobsStore } from '../../agents/cache.ts'
import { QUOTE_STORE, getDailyQuote } from '../../agents/daily-quote.ts'
import { addDays, todayIn } from '../../agents/dates.ts'

/**
 * Scheduled: generates the quote ahead of time so visitors never wait for it.
 * Covers today and tomorrow (US Eastern); dates already cached are skipped, so
 * a normal run writes just one quote.
 */
export default async () => {
  const store = blobsStore(QUOTE_STORE)
  const today = todayIn()
  for (const date of [today, addDays(today, 1)]) {
    const { quote, cached } = await getDailyQuote(date, { store })
    console.info(`[daily-quote] ${date} (${quote.theme}): ${cached ? 'already cached' : 'generated'}`)
  }
}

export const config: Config = {
  // 05:00 UTC = midnight or 1 a.m. US Eastern.
  schedule: '0 5 * * *',
}
