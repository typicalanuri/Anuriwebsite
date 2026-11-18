import launchAreasJson from '../data/launch-areas.json'
import { LaunchArea, type LatLng, type Locality } from '../schemas.ts'

export const LAUNCH_AREAS: LaunchArea[] = LaunchArea.array().parse(launchAreasJson)

const EARTH_RADIUS_MILES = 3958.8
const toRadians = (degrees: number) => (degrees * Math.PI) / 180

/** Great-circle distance between two points, in miles. */
export function distanceMiles(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.lat - a.lat)
  const dLng = toRadians(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(h))
}

/** Rounds coordinates to 2 decimals (~1 km) for privacy, as soon as they arrive (plan §8). */
export function roundForPrivacy(point: LatLng): LatLng {
  const round = (value: number) => Math.round(value * 100) / 100
  return { lat: round(point.lat), lng: round(point.lng) }
}

/** True when the point is inside any of the area's locality circles. */
export function areaCovers(area: LaunchArea, point: LatLng): boolean {
  return area.localities.some((locality) => distanceMiles(point, locality) <= locality.coverageMiles)
}

/** The launch area whose OSM coverage contains this point, if any. */
export function launchAreaCovering(point: LatLng, areas: LaunchArea[] = LAUNCH_AREAS): LaunchArea | null {
  return areas.find((area) => areaCovers(area, point)) ?? null
}

/** A launch-area locality matching typed text such as "Roswell, GA", without any network call. */
export function localityByName(text: string, areas: LaunchArea[] = LAUNCH_AREAS): { area: LaunchArea; locality: Locality } | null {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ')
  for (const area of areas) {
    const locality = area.localities.find((l) => l.aliases.includes(normalized))
    if (locality) return { area, locality }
  }
  return null
}
