/**
 * Turns `osmium export --format geojsonseq --attributes type,id` output into
 * agents/data/osm-places/{areaId}.json (plan §3.6).
 *
 *   tsx agents/data-jobs/build-osm-places.ts <areaId> <input.geojsonseq>
 *
 * Run by build-osm-data.sh, which the weekly osm-data workflow calls.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { classifyTags } from '../data/osm-tags.ts'
import { areaCovers, LAUNCH_AREAS } from '../tools/geo.ts'
import { OsmDataset, type LaunchArea, type OsmPlace } from '../schemas.ts'

export const OSM_ATTRIBUTION = '© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)'

type Position = [number, number]
interface Feature {
  type: 'Feature'
  geometry: { type: string; coordinates: unknown } | null
  properties: Record<string, string | number>
}

const OSM_TYPES: Record<string, string> = { n: 'node', w: 'way', r: 'relation', node: 'node', way: 'way', relation: 'relation' }
const LIFECYCLE_PREFIXES = ['disused:', 'abandoned:', 'was:', 'demolished:', 'removed:']

/** Average of all positions in any GeoJSON geometry: good enough to place a building or park. */
function centre(geometry: Feature['geometry']): Position | null {
  if (!geometry) return null
  const positions: Position[] = []
  const walk = (value: unknown) => {
    if (Array.isArray(value) && typeof value[0] === 'number') positions.push(value as Position)
    else if (Array.isArray(value)) value.forEach(walk)
  }
  walk(geometry.coordinates)
  if (!positions.length) return null
  const sum = positions.reduce(([x, y], [px, py]) => [x + px, y + py], [0, 0])
  return [sum[0] / positions.length, sum[1] / positions.length]
}

function formatAddress(tags: Record<string, string>): string | null {
  const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ')
  const stateZip = [tags['addr:state'], tags['addr:postcode']].filter(Boolean).join(' ')
  const parts = [street, tags['addr:city'], stateZip].filter(Boolean)
  // A street is the minimum for an address someone could actually visit.
  return street ? parts.join(', ') : null
}

/** Converts one exported feature into an OsmPlace, or null if it isn't usable. */
export function toOsmPlace(feature: Feature, area: LaunchArea): OsmPlace | null {
  const { '@type': rawType, '@id': rawId, ...rest } = feature.properties
  const tags = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, String(value)]))
  const type = OSM_TYPES[String(rawType)]
  const name = tags.name?.trim()
  const point = centre(feature.geometry)
  if (!type || rawId === undefined || !name || !point) return null

  const [lng, lat] = point
  if (!areaCovers(area, { lat, lng })) return null

  const { categories, matchedTags } = classifyTags(tags)
  if (!categories.length) return null

  return {
    ref: `${type}/${rawId}`,
    name,
    categories,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    address: formatAddress(tags),
    phone: tags.phone ?? tags['contact:phone'] ?? null,
    website: tags.website ?? tags['contact:website'] ?? null,
    openingHours: tags.opening_hours ?? null,
    checkDate: tags.check_date ?? tags['survey:date'] ?? null,
    closed:
      tags.opening_hours?.trim().toLowerCase() === 'closed' ||
      Object.keys(tags).some((key) => LIFECYCLE_PREFIXES.some((prefix) => key.startsWith(prefix))),
    matchedTags,
  }
}

/** Parses GeoJSON text sequences (one feature per line, optionally prefixed with the RS character). */
export function parseGeojsonSeq(text: string): Feature[] {
  return text
    .split('\n')
    // osmium may start each record with the ASCII record separator (RS, code 0x1e).
    .map((line) => (line.charCodeAt(0) === 0x1e ? line.slice(1) : line).trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Feature)
}

export function buildDataset(features: Feature[], area: LaunchArea, generatedAt = new Date().toISOString()): OsmDataset {
  const places = features
    .map((feature) => toOsmPlace(feature, area))
    .filter((place): place is OsmPlace => place !== null)
    .sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true })) // stable order → small weekly diffs
  return OsmDataset.parse({ areaId: area.id, generatedAt, attribution: OSM_ATTRIBUTION, places })
}

// CLI entry point
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [areaId, inputPath] = process.argv.slice(2)
  const area = LAUNCH_AREAS.find((a) => a.id === areaId)
  if (!area || !inputPath) {
    console.error('Usage: build-osm-places.ts <areaId> <input.geojsonseq>')
    process.exit(1)
  }
  const dataset = buildDataset(parseGeojsonSeq(readFileSync(inputPath, 'utf8')), area)
  const outPath = fileURLToPath(new URL(`../data/osm-places/${area.id}.json`, import.meta.url))
  writeFileSync(outPath, JSON.stringify(dataset, null, 1) + '\n')
  const byCategory = Object.fromEntries(
    (['Movement', 'Mind', 'Nutrition'] as const).map((c) => [c, dataset.places.filter((p) => p.categories.includes(c)).length]),
  )
  console.log(`${area.id}: ${dataset.places.length} places ${JSON.stringify(byCategory)} → ${outPath}`)
}
