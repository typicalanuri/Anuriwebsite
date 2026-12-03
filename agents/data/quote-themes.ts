/**
 * Daily quote themes (plan §4.2, pick_theme), drawn from the Daily page's
 * morning / midday / evening practices. One theme per day, in a fixed rotation,
 * so every user sees the same theme on the same date.
 */
export const QUOTE_THEMES = [
  'morning motivation',
  'love',
  'gratitude',
  'rest',
  'consistency',
  'nourishment',
  'stillness',
  'strength',
  'breath',
  'sleep',
  'boundaries',
  'small steps',
  'connection',
  'listening to your body',
  'movement',
  'social media break',
  'self-care'
] as const

export type QuoteTheme = (typeof QUOTE_THEMES)[number]
