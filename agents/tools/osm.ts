/**
 * OpenStreetMap tools (plan §2, §3.4):
 * - Nominatim geocoding (live, free; max 1 request/s, real User-Agent, cached)
 * - Place lookup and name matching in the pre-downloaded OSM data (no network)
 */
import { distance as levenshtein } from 'fastest-levenshtein'
import { agentsConfig, userAgent } from '../config.ts'
import { OSM_DATASETS } from '../data/osm-places/index.ts'
import type { Category, LatLng, OsmDataset, OsmPlace, ResolvedPlace } from '../schemas.ts'
import { distanceMiles, launchAreaCovering, localityByName, roundForPrivacy } from './geo.ts'

// ── Nominatim ────────────────────────────────────────────────────────────────

export class NotInUsError extends Error {
  readonly label: string
  constructor(label: string) {
    super(`Location is outside the US: ${label}`)
    this.label = label
  }
}

interface NominatimResult {
  lat: string
  lon: string
  display_name: string
  address?: { city?: string; town?: string; village?: string; hamlet?: string; state?: string; country_code?: string; 'ISO3166-2-lvl4'?: string }
}

export interface NominatimOptions {
  fetch: typeof fetch
  now: () => number
  sleep: (ms: number) => Promise<void>
  baseUrl: string
  /** Required by the Nominatim usage policy; sent in the User-Agent. */
  contactEmail: string | undefined
}

const defaultOptions = (): NominatimOptions => ({
  fetch,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  baseUrl: agentsConfig.nominatimUrl,
  contactEmail: agentsConfig.osmContactEmail,
})

const MIN_INTERVAL_MS = 1100 // Nominatim policy: at most 1 request per second

/**
 * Creates a Nominatim client that spaces requests ≥ 1.1 s apart and caches answers.
 * The throttle is per function instance; plan §8 adds a shared Blobs timestamp later.
 */
export function createNominatim(overrides: Partial<NominatimOptions> = {}) {
  const deps = { ...defaultOptions(), ...overrides }
  let queue: Promise<unknown> = Promise.resolve()
  let lastRequestAt = -Infinity
  const cache = new Map<string, Promise<NominatimResult | null>>()

  function throttled<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const waitMs = lastRequestAt + MIN_INTERVAL_MS - deps.now()
      if (waitMs > 0) await deps.sleep(waitMs)
      lastRequestAt = deps.now()
      return task()
    })
    queue = run.catch(() => undefined)
    return run
  }

  async function request(path: '/search' | '/reverse', params: Record<string, string>): Promise<NominatimResult | null> {
    if (!deps.contactEmail) throw new Error('OSM_CONTACT_EMAIL is not set (required by the Nominatim usage policy)')
    const url = new URL(path, deps.baseUrl)
    url.search = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', ...params }).toString()
    const key = url.toString()

    const cached = cache.get(key)
    if (cached) return cached
    const pending = throttled(async () => {
      const res = await deps.fetch(url, { headers: { 'User-Agent': userAgent(deps.contactEmail) }, signal: AbortSignal.timeout(5000) })
      if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`)
      const json = (await res.json()) as NominatimResult | NominatimResult[] | { error: string }
      if (Array.isArray(json)) return json[0] ?? null
      return 'error' in json ? null : json
    })
    cache.set(key, pending)
    pending.catch(() => cache.delete(key)) // don't cache failures
    return pending
  }

  function toResolved(result: NominatimResult): ResolvedPlace {
    const address = result.address ?? {}
    if (address.country_code !== 'us') throw new NotInUsError(result.display_name)
    const point = roundForPrivacy({ lat: Number(result.lat), lng: Number(result.lon) })
    const city = address.city ?? address.town ?? address.village ?? address.hamlet ?? null
    const state = address['ISO3166-2-lvl4']?.replace(/^US-/, '') ?? address.state ?? null
    return {
      ...point,
      label: [city, state].filter(Boolean).join(', ') || result.display_name,
      city,
      state,
      launchAreaId: launchAreaCovering(point)?.id ?? null,
    }
  }

  return {
    /** Text such as "Atlanta, GA" or a ZIP code → a US place, or null if nothing matched. Throws NotInUsError. */
    async geocode(text: string): Promise<ResolvedPlace | null> {
      const known = localityByName(text)
      if (known) {
        const { area, locality } = known
        return { lat: locality.lat, lng: locality.lng, label: `${locality.name}, ${area.state}`, city: locality.name, state: area.state, launchAreaId: area.id }
      }
      // No country filter on purpose: "Paris" should be reported as outside the US, not resolved to Paris, TX.
      const result = await request('/search', { q: text, limit: '1' })
      return result ? toResolved(result) : null
    },

    /**
     * A business's street address → its coordinates, for V1b. Not rounded (it isn't the user's
     * location). Null when nothing matched or the match is outside the US.
     */
    async geocodeAddress(address: string): Promise<(LatLng & { label: string }) | null> {
      const result = await request('/search', { q: address, limit: '1', countrycodes: 'us' })
      if (!result || result.address?.country_code !== 'us') return null
      return { lat: Number(result.lat), lng: Number(result.lon), label: result.display_name }
    },

    /** Browser coordinates → a US place (coordinates are rounded first). Throws NotInUsError. */
    async reverse(point: LatLng): Promise<ResolvedPlace | null> {
      const rounded = roundForPrivacy(point)
      const result = await request('/reverse', { lat: String(rounded.lat), lon: String(rounded.lng), zoom: '10' })
      return result ? toResolved(result) : null
    },
  }
}

export type Nominatim = ReturnType<typeof createNominatim>

export const nominatim = createNominatim()

// ── Pre-downloaded OSM data ──────────────────────────────────────────────────

export class OsmDataMissingError extends Error {
  constructor(areaId: string) {
    super(`OSM data for ${areaId} has not been built yet. Run agents/data-jobs/build-osm-data.sh or the osm-data workflow.`)
  }
}

export interface NearbyPlace extends OsmPlace {
  distanceMiles: number
}

function datasetFor(areaId: string, datasets: Record<string, OsmDataset>): OsmDataset {
  const dataset = datasets[areaId]
  if (!dataset || dataset.generatedAt === null) throw new OsmDataMissingError(areaId)
  return dataset
}

/**
 * Open places near a point in a launch area's OSM data, nearest first.
 * Returns [] outside launch areas (there is no data there).
 */
export function findOsmPlaces(
  point: LatLng,
  options: { radiusMiles: number; category?: Category; limit?: number },
  datasets: Record<string, OsmDataset> = OSM_DATASETS,
): NearbyPlace[] {
  const area = launchAreaCovering(point)
  if (!area) return []
  return datasetFor(area.id, datasets)
    .places.filter((place) => !place.closed && (!options.category || place.categories.includes(options.category)))
    .map((place) => ({ ...place, distanceMiles: Math.round(distanceMiles(point, place) * 10) / 10 }))
    .filter((place) => place.distanceMiles <= options.radiusMiles)
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, options.limit ?? Infinity)
}

/** Lower-case, "&" → "and", punctuation and a leading "the" removed. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/^the /, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 1 = identical names, 0 = nothing in common (normalized Levenshtein). */
export function nameSimilarity(a: string, b: string): number {
  const x = normalizeName(a)
  const y = normalizeName(b)
  const longest = Math.max(x.length, y.length)
  return longest === 0 ? 0 : 1 - levenshtein(x, y) / longest
}

export const NAME_MATCH_THRESHOLD = 0.85

/**
 * V1a: the OSM place that best matches a candidate's name within the radius, if similarity ≥ 0.85.
 * In a launch area, a candidate with no match here falls back to the website check (V1b).
 */
export function matchOsmPlace(
  name: string,
  point: LatLng,
  radiusMiles: number,
  datasets: Record<string, OsmDataset> = OSM_DATASETS,
): (NearbyPlace & { similarity: number }) | null {
  let best: (NearbyPlace & { similarity: number }) | null = null
  for (const place of findOsmPlaces(point, { radiusMiles }, datasets)) {
    const similarity = nameSimilarity(name, place.name)
    if (similarity >= NAME_MATCH_THRESHOLD && (!best || similarity > best.similarity)) best = { ...place, similarity }
  }
  return best
}
