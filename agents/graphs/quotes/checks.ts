/**
 * Rule-based tone checks (plan §4.2, tone_review). They run before the LLM
 * review, cost nothing, and catch the clear-cut failures.
 */
import blocklist from '../../data/quote-blocklist.json'

export const MAX_QUOTE_WORDS = 40

/** Phrases that signal medical/diet claims, toxic positivity, or shame and hustle framing. */
const BANNED_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bdetox/i, reason: 'medical or diet claim ("detox")' },
  { pattern: /\bburn(s|ing)?\s+(fat|calories)\b/i, reason: 'diet claim ("burn fat")' },
  { pattern: /\bcure[sd]?\b|\bheals? (any|every)/i, reason: 'medical claim ("cure")' },
  { pattern: /\b(lose|losing|lost) (the )?weight\b|\bweight[- ]loss\b|\bslim(mer)? down\b/i, reason: 'weight-loss framing' },
  { pattern: /\bskinny\b|\bflat (belly|stomach)\b|\bbody goals?\b/i, reason: 'body-shape framing' },
  { pattern: /\bboost(s|ing)? (your )?(immune|immunity|metabolism)\b/i, reason: 'medical claim ("boost immunity")' },
  { pattern: /\bclean eating\b|\bcheat (meal|day)s?\b|\bguilt[- ]free\b/i, reason: 'diet-culture language' },
  { pattern: /\bno excuses\b|\bhustle\b|\bgrind\b|\bearn (it|your)\b/i, reason: 'hustle framing' },
  { pattern: /\bthink positive\b|\bpositive vibes\b|\bonly positive\b/i, reason: 'toxic positivity' },
  { pattern: /\blazy\b|\bshould be ashamed\b|\bno one cares\b/i, reason: 'shame framing' },
  { pattern: /#\w/, reason: 'hashtag' },
  { pattern: /\p{Extended_Pictographic}/u, reason: 'emoji' },
]

/** Trims whitespace and any quotation marks the model wrapped the quote in. */
export function normalizeQuote(text: string): string {
  return text
    .trim()
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length

/** Problems with a quote, as short reasons. An empty list means the rules passed. */
export function checkQuoteText(text: string, recent: string[] = []): string[] {
  const problems: string[] = []
  const lower = text.toLowerCase().replace(/[’]/g, "'")
  if (!text) problems.push('empty')
  const words = countWords(text)
  if (words > MAX_QUOTE_WORDS) problems.push(`too long (${words} words, max ${MAX_QUOTE_WORDS})`)
  for (const { pattern, reason } of BANNED_PATTERNS) if (pattern.test(text)) problems.push(reason)
  for (const phrase of blocklist) if (lower.includes(phrase)) problems.push(`cliché ("${phrase}")`)
  if (/\s[—–-]\s*[A-Z][\w.]+(\s[A-Z][\w.]+)*\s*$/.test(text)) problems.push('includes an attribution')
  if (recent.some((r) => r.toLowerCase() === text.toLowerCase())) problems.push('repeats a recent quote')
  return problems
}
