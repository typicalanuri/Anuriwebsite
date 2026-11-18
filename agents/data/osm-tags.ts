/**
 * Which OpenStreetMap places count as wellness resources (plan §3.2).
 * Used by the weekly data job (to filter the Geofabrik extract) and at runtime.
 *
 * Each rule has a primary tag (what osmium filters on) and an optional extra
 * condition, checked when the place is classified.
 */
import type { Category } from '../schemas.ts'

type Tags = Record<string, string>

export interface TagRule {
  /** Primary tag as "key=value"; osmium keeps every element that has it. */
  tag: string
  /** Extra condition on the element's other tags. */
  when?: (tags: Tags) => boolean
  /** Label recorded in `matchedTags` (defaults to `tag`). */
  label?: string
}

/** Values of a semicolon-separated OSM tag, e.g. "women;mental_health". */
const values = (value: string | undefined) => (value ?? '').split(';').map((v) => v.trim().toLowerCase())

/** Social facilities that are support services, not residential care (assisted living, nursing homes…). */
const SOCIAL_FACILITY_FOR = ['mental_health', 'women', 'abused', 'victim', 'drug_addicted']
const SOCIAL_FACILITY_TYPES = ['outreach', 'ambulatory_care']

export const CATEGORY_RULES: Record<Category, readonly TagRule[]> = {
  Movement: [
    { tag: 'leisure=fitness_centre' },
    { tag: 'leisure=sports_centre' },
    { tag: 'sport=yoga' },
    { tag: 'sport=pilates' },
    // Parks were removed: 59% of the first Atlanta build, and a park on its own isn't a resource.
  ],
  Mind: [
    { tag: 'healthcare=psychotherapist' },
    { tag: 'healthcare=counselling' },
    { tag: 'healthcare=psychologist' },
    {
      tag: 'healthcare=doctor',
      when: (tags) => values(tags['healthcare:speciality']).some((v) => v.startsWith('psychiatr')),
      label: 'healthcare=doctor+psychiatry',
    },
    {
      tag: 'amenity=social_facility',
      when: (tags) =>
        values(tags['social_facility:for']).some((v) => SOCIAL_FACILITY_FOR.includes(v)) ||
        values(tags.social_facility).some((v) => SOCIAL_FACILITY_TYPES.includes(v)),
      label: 'amenity=social_facility (support services)',
    },
    { tag: 'amenity=community_centre' },
  ],
  Nutrition: [
    { tag: 'healthcare=dietitian' },
    { tag: 'healthcare=nutrition_counselling' },
    { tag: 'shop=health_food' },
    { tag: 'amenity=marketplace' }, // farmers markets
    { tag: 'shop=greengrocer' },
  ],
}

const ALL_RULES = Object.values(CATEGORY_RULES).flat()

/** Filter expressions for `osmium tags-filter`, e.g. "nwr/sport=yoga". */
export function osmiumFilterExpressions(): string[] {
  return [...new Set(ALL_RULES.map((rule) => `nwr/${rule.tag}`))]
}

function matches(rule: TagRule, tags: Tags): boolean {
  const [key, value] = rule.tag.split('=')
  return tags[key] === value && (!rule.when || rule.when(tags))
}

/** Which categories a place belongs to, and which rules put it there. */
export function classifyTags(tags: Tags): { categories: Category[]; matchedTags: string[] } {
  const categories = (Object.keys(CATEGORY_RULES) as Category[]).filter((category) =>
    CATEGORY_RULES[category].some((rule) => matches(rule, tags)),
  )
  const matchedTags = [...new Set(ALL_RULES.filter((rule) => matches(rule, tags)).map((rule) => rule.label ?? rule.tag))]
  return { categories, matchedTags }
}
