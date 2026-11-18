import launchCitiesJson from '../data/launch-cities.json'
import { LaunchCity, type LatLng } from '../schemas.ts'

export const LAUNCH_CITIES: LaunchCity[] = LaunchCity.array().parse(launchCitiesJson)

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

/** The launch city whose OSM coverage area contains this point, if any. */
export function launchCityCovering(point: LatLng, cities: LaunchCity[] = LAUNCH_CITIES): LaunchCity | null {
  return cities.find((city) => distanceMiles(point, city) <= city.coverageMiles) ?? null
}

/** A launch city matching typed text such as "Atlanta, GA", without any network call. */
export function launchCityByName(text: string, cities: LaunchCity[] = LAUNCH_CITIES): LaunchCity | null {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ')
  return cities.find((city) => city.aliases.includes(normalized)) ?? null
}
