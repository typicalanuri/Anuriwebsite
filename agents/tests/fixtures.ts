import type { OsmDataset, OsmPlace } from '../schemas.ts'

export const ATLANTA = { lat: 33.749, lng: -84.388 }

export function place(overrides: Partial<OsmPlace> & Pick<OsmPlace, 'ref' | 'name'>): OsmPlace {
  return {
    categories: ['Movement'],
    lat: ATLANTA.lat,
    lng: ATLANTA.lng,
    address: null,
    phone: null,
    website: null,
    openingHours: null,
    checkDate: null,
    closed: false,
    matchedTags: ['sport=yoga'],
    ...overrides,
  }
}

/** A small Atlanta dataset: two yoga studios, a closed gym, a therapist, a market far out of town. */
export const ATLANTA_DATASET: OsmDataset = {
  areaId: 'atlanta-ga',
  generatedAt: '2026-11-16T06:00:00Z',
  attribution: '© OpenStreetMap contributors',
  places: [
    place({ ref: 'node/1', name: 'Highland Yoga', lat: 33.7735, lng: -84.3528, website: 'https://highlandyoga.com', address: '1544 Piedmont Ave NE, Atlanta, GA 30324' }),
    place({ ref: 'node/2', name: 'Sweat & Soul Pilates', lat: 33.752, lng: -84.39, matchedTags: ['sport=pilates'] }),
    place({ ref: 'way/3', name: 'Old Iron Gym', closed: true, matchedTags: ['leisure=fitness_centre'] }),
    place({ ref: 'node/4', name: 'Peachtree Counseling', categories: ['Mind'], lat: 33.79, lng: -84.38, matchedTags: ['healthcare=counselling'] }),
    place({ ref: 'node/5', name: 'Far Away Market', categories: ['Nutrition'], lat: 33.95, lng: -84.1, matchedTags: ['amenity=marketplace'] }),
  ],
}

/** A fetch stand-in that answers from a function, recording each call. */
export function fakeFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString()
    calls.push({ url, init })
    const res = await respond(url, init)
    // Real responses carry their final URL; `new Response()` leaves it empty.
    Object.defineProperty(res, 'url', { value: url })
    return res
  }) as typeof fetch
  return Object.assign(fn, { calls })
}
