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

/** A city or suburb inside a launch area, with its own centre and coverage radius. */
export const Locality = z.object({
  name: z.string(),
  /** Lower-case inputs that resolve to this locality without a geocoding call. */
  aliases: z.array(z.string()),
  lat: z.number(),
  lng: z.number(),
  /** Pre-downloaded OSM data covers this radius around the locality's centre. */
  coverageMiles: z.number().positive(),
})
export type Locality = z.infer<typeof Locality>

/**
 * A metro area with pre-downloaded OSM data (plan §3.6), e.g. Atlanta + nearby suburbs.
 * Its coverage is the union of its localities' circles; it has one OSM dataset.
 */
export const LaunchArea = z.object({
  id: z.string(),
  name: z.string(),
  state: z.string().length(2),
  /** Geofabrik extract path, e.g. "north-america/us/georgia". */
  geofabrikRegion: z.string(),
  localities: z.array(Locality).min(1),
})
export type LaunchArea = z.infer<typeof LaunchArea>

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
  areaId: z.string(),
  /** null until the osm-data job has built this area's data. */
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
  /** Set when the point is inside a launch area's OSM coverage. */
  launchAreaId: string | null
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

const quoteFields = {
  text: z.string().min(1),
  theme: z.string(),
  /** yyyy-mm-dd */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}

/**
 * The daily quote (plan §4.3): one written by Claude or from the fallback list, shown
 * with no author; or a real quote from the hand-checked library, shown with its author and source.
 */
export const Quote = z.discriminatedUnion('kind', [
  z.object({ ...quoteFields, kind: z.literal('unattributed') }),
  z.object({
    ...quoteFields,
    kind: z.literal('attributed'),
    author: z.string().min(1),
    /** Book, speech or interview the words come from, e.g. "Peace Is Every Step (1991)". */
    source: z.string().min(1),
  }),
])
export type Quote = z.infer<typeof Quote>

// ── Resource Agent (plan §3) ─────────────────────────────────────────────────

export const CATEGORIES = Category.options

/** POST /api/resources body. Give a typed location or browser coordinates. */
export const ResourceRequest = z
  .object({
    location: z.string().trim().min(2).max(100).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    categories: z.array(Category).min(1).default([...CATEGORIES]),
    radiusMiles: z.number().min(1).max(25).default(10),
    limitPerCategory: z.number().int().min(1).max(8).default(5),
  })
  .refine((r) => r.location !== undefined || (r.lat !== undefined && r.lng !== undefined), {
    message: 'Give a location, or both lat and lng',
  })
export type ResourceRequest = z.infer<typeof ResourceRequest>

/** How a resource passed the checks in plan §3.4. Returned to the client for the "Verified" label. */
export const Verification = z.object({
  /** V1: found in the pre-downloaded OSM data (a), or on its own website (b). */
  via: z.enum(['osm', 'website']),
  osmRef: z.string().nullable(),
  /** V1a: name similarity to the OSM entry. */
  nameSimilarity: z.number().nullable(),
  /** V3: the website answered. Null when the place lists no website. */
  websiteOk: z.boolean().nullable(),
  /** V1b: the place's name appears on its own site. */
  nameOnSite: z.boolean().nullable(),
  /** V5: where the address and phone came from. Never from the LLM. */
  addressFrom: z.enum(['osm', 'website']).nullable(),
  phoneFrom: z.enum(['osm', 'website']).nullable(),
  checkedAt: z.string(),
})
export type Verification = z.infer<typeof Verification>

export const Resource = z.object({
  id: z.string(),
  name: z.string(),
  kind: Category,
  address: z.string().nullable(),
  lat: z.number(),
  lng: z.number(),
  /** Calculated, never written by the LLM. */
  distanceMiles: z.number(),
  website: z.string().nullable(),
  phone: z.string().nullable(),
  /** Short line in the brand voice, e.g. "Free Sunday sits". */
  note: z.string().max(60),
  /** Only tags whose wording appears on the place's own website (V4). */
  tags: z.array(z.string()),
  /** Pages that back the resource: its website, and search results that named it. */
  sources: z.array(z.string()),
  osmRef: z.string().nullable(),
  verifiedVia: z.enum(['osm', 'website']),
  verification: Verification,
  verifiedAt: z.string(),
})
export type Resource = z.infer<typeof Resource>

/** Why a candidate wasn't shown. Kept for evals and debugging, never shown to users. */
export interface Rejection {
  name: string
  kind: Category
  reason: string
}

/** Result of a finished resource job, and the cached value. */
export const ResourceResults = z.object({
  location: z.string(),
  resources: z.array(Resource),
  generatedAt: z.string(),
  /** Map data credit (ODbL), present when any result came from OSM. */
  attribution: z.string().nullable(),
})
export type ResourceResults = z.infer<typeof ResourceResults>
