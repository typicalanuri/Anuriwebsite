import type { Category } from '../schemas.ts'

/**
 * Tags a resource can carry (plan §3.1), the categories each applies to, and the
 * wording that must appear on the place's own website for the tag to be shown (V4).
 * Tags are found by these patterns, never proposed by the LLM, so every shown tag
 * has its evidence on the site.
 *
 * Patterns are case-insensitive. Keep them specific: "free" alone would match
 * "free parking", and "all levels" alone matches "all levels of care" on a clinic's site.
 */
export const RESOURCE_TAGS: Record<string, { kinds: Category[]; patterns: RegExp[] }> = {
  'women-only': { kinds: ['Movement', 'Mind', 'Nutrition'], patterns: [/\bwomen[- ]only\b/i, /\bfor women only\b/i, /\bladies[- ]only\b/i] },
  'women-owned': { kinds: ['Movement', 'Mind', 'Nutrition'], patterns: [/\b(women|woman|female)[- ]owned\b/i] },
  'beginner-friendly': {
    kinds: ['Movement'],
    patterns: [/\bbeginners? (welcome|friendly|classes?)\b/i, /\ball (fitness |experience )?levels\b(?! of care)/i, /\bnew to (yoga|pilates|fitness|running)\b/i],
  },
  'free-classes': { kinds: ['Movement'], patterns: [/\bfree (community )?class(es)?\b/i, /\bdonation[- ]based\b/i, /\bpay what you can\b/i] },
  'sliding-scale': { kinds: ['Movement', 'Mind', 'Nutrition'], patterns: [/\bsliding[- ]scale\b/i, /\bincome[- ]based (fees?|pricing|rates?)\b/i, /\breduced[- ]fee\b/i] },
  'accepts-insurance': {
    kinds: ['Mind', 'Nutrition'],
    patterns: [/\baccepts? (most )?(major )?insurance\b/i, /\bin[- ]network (with|provider)\b/i, /\binsurance (is )?accepted\b/i],
  },
  telehealth: { kinds: ['Mind', 'Nutrition'], patterns: [/\btelehealth\b/i, /\bteletherapy\b/i, /\bvirtual (sessions|therapy|appointments)\b/i, /\bonline therapy\b/i] },
  'support-groups': { kinds: ['Mind'], patterns: [/\bsupport groups?\b/i] },
  'snap-ebt': { kinds: ['Nutrition'], patterns: [/\b(accepts?|we take) (snap|ebt)\b/i, /\bsnap\/ebt\b/i, /\bebt\/snap\b/i] },
}

/** Tags for this category whose wording appears in the text (V4). */
export function tagsFoundIn(text: string, kind: Category): string[] {
  return Object.entries(RESOURCE_TAGS)
    .filter(([, tag]) => tag.kinds.includes(kind) && tag.patterns.some((pattern) => pattern.test(text)))
    .map(([name]) => name)
}
