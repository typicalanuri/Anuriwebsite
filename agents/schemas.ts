/**
 * Shared data shapes for the agent tools and graphs.
 * zod schemas validate data crossing a boundary (files, APIs); the inferred
 * types are used everywhere else.
 */
import { z } from 'zod'

export const Category = z.enum(['Movement', 'Mind', 'Nutrition'])
export type Category = z.infer<typeof Category>

export interface LatLng {
  lat: number
  lng: number
}

export const LaunchCity = z.object({
  id: z.string(),
  name: z.string(),
  state: z.string().length(2),
  /** Lower-case inputs that resolve to this city without a geocoding call. */
  aliases: z.array(z.string()),
  lat: z.number(),
  lng: z.number(),
  /** Pre-downloaded OSM data covers this radius around the city centre. */
  coverageMiles: z.number().positive(),
  /** Geofabrik extract path, e.g. "north-america/us/georgia". */
  geofabrikRegion: z.string(),
})
export type LaunchCity = z.infer<typeof LaunchCity>

/** A place from the pre-downloaded OpenStreetMap data. Contact details here are trusted (V5). */
export const OsmPlace = z.object({
  /** OSM element reference, e.g. "node/123456789". */
  ref: z.string().regex(/^(node|way|relation)\/\d+$/),
  name: z.string().min(1),
  categories: z.array(Category).min(1),
  lat: z.number(),
  lng: z.number(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  website: z.string().nullable(),
  openingHours: z.string().nullable(),
  /** OSM `check_date` / `survey:date`, used for V7. */
  checkDate: z.string().nullable(),
  /** Lifecycle-prefixed tags or `opening_hours=closed` (V2). */
  closed: z.boolean(),
  /** The OSM tags that put this place in its categories, e.g. "sport=yoga". */
  matchedTags: z.array(z.string()),
})
export type OsmPlace = z.infer<typeof OsmPlace>

export const OsmDataset = z.object({
  cityId: z.string(),
  /** null until the osm-data job has built this city's data. */
  generatedAt: z.string().nullable(),
  attribution: z.string(),
  places: z.array(OsmPlace),
})
export type OsmDataset = z.infer<typeof OsmDataset>

/** Where the user is, after geocoding. */
export interface ResolvedPlace extends LatLng {
  label: string
  city: string | null
  state: string | null
  /** Set when the point is inside a launch city's OSM coverage area. */
  launchCityId: string | null
}

/** One web page found by Claude's web search. */
export interface SearchHit {
  url: string
  title: string | null
  /** How old the page is, as reported by the search tool (e.g. "3 months ago"). */
  pageAge: string | null
  /** Passages Claude cited from this page. */
  citedText: string[]
}
