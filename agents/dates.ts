/** Calendar-date helpers. Dates are "yyyy-mm-dd" strings with no time zone of their own. */

/** anuri is US-only at launch; the daily quote changes at midnight US Eastern. */
export const DEFAULT_TIME_ZONE = 'America/New_York'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MS_PER_DAY = 86_400_000

/** True for a real calendar date such as "2026-11-17" (rejects "2026-02-30"). */
export function isIsoDate(text: string): boolean {
  if (!ISO_DATE.test(text)) return false
  return new Date(`${text}T00:00:00Z`).toISOString().startsWith(text)
}

/** Today's date in a time zone. */
export function todayIn(timeZone = DEFAULT_TIME_ZONE, now = new Date()): string {
  // en-CA formats as yyyy-mm-dd.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** Whole days since 1970-01-01 for a yyyy-mm-dd date. */
export function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY)
}

export function addDays(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * MS_PER_DAY).toISOString().slice(0, 10)
}
