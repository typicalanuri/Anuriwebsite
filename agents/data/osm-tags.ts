/**
 * Category → OpenStreetMap tags (plan §3.2). Used both by the weekly data job
 * (to filter the Geofabrik extract) and at runtime (to classify places).
 */
import type { Category } from '../schemas.ts'

export const CATEGORY_TAGS: Record<Category, readonly string[]> = {
  Movement: [
    'leisure=fitness_centre',
    'leisure=sports_centre',
    'sport=yoga',
    'sport=pilates',
    'leisure=park', // walking groups
  ],
  Mind: [
    'healthcare=psychotherapist',
    'healthcare=counselling',
    'amenity=social_facility',
    'amenity=community_centre',
  ],
  Nutrition: [
    'shop=health_food',
    'amenity=marketplace', // farmers markets
    'healthcare=dietitian',
    'shop=greengrocer',
  ],
}

const ALL_TAGS = [...new Set(Object.values(CATEGORY_TAGS).flat())]

/** Filter expressions for `osmium tags-filter`, e.g. "nwr/sport=yoga". */
export function osmiumFilterExpressions(): string[] {
  return ALL_TAGS.map((tag) => `nwr/${tag}`)
}

/** Which categories a place belongs to, and which of its tags put it there. */
export function classifyTags(tags: Record<string, string>): { categories: Category[]; matchedTags: string[] } {
  const matchedTags = ALL_TAGS.filter((tag) => {
    const [key, value] = tag.split('=')
    return tags[key] === value
  })
  const categories = (Object.keys(CATEGORY_TAGS) as Category[]).filter((category) =>
    CATEGORY_TAGS[category].some((tag) => matchedTags.includes(tag)),
  )
  return { categories, matchedTags }
}
