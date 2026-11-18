import { describe, expect, it } from 'vitest'
import { createNominatim, findOsmPlaces, matchOsmPlace, nameSimilarity, NotInUsError, OsmDataMissingError } from '../tools/osm.ts'
import { ATLANTA, ATLANTA_DATASET, fakeFetch } from './fixtures.ts'

const datasets = { 'atlanta-ga': ATLANTA_DATASET }

describe('pre-downloaded OSM data', () => {
  it('finds open places near a point, nearest first, by category', () => {
    const results = findOsmPlaces(ATLANTA, { radiusMiles: 10, category: 'Movement' }, datasets)
    expect(results.map((p) => p.name)).toEqual(['Sweat & Soul Pilates', 'Highland Yoga']) // closed gym excluded
    expect(results[0].distanceMiles).toBeLessThan(results[1].distanceMiles)
  })

  it('respects the radius', () => {
    expect(findOsmPlaces(ATLANTA, { radiusMiles: 10, category: 'Nutrition' }, datasets)).toEqual([])
  })

  it('returns nothing outside launch-city areas', () => {
    expect(findOsmPlaces({ lat: 32.08, lng: -81.09 }, { radiusMiles: 10 }, datasets)).toEqual([])
  })

  it('fails loudly if the city data has not been built', () => {
    const empty = { 'atlanta-ga': { ...ATLANTA_DATASET, generatedAt: null } }
    expect(() => findOsmPlaces(ATLANTA, { radiusMiles: 10 }, empty)).toThrow(OsmDataMissingError)
  })

  it('matches candidate names (V1a) at similarity ≥ 0.85', () => {
    expect(nameSimilarity('The Highland Yoga', 'highland yoga')).toBe(1)
    expect(nameSimilarity('Sweat and Soul Pilates', 'Sweat & Soul Pilates')).toBe(1)
    expect(matchOsmPlace('Highland Yoga Studio', ATLANTA, 10, datasets)).toBeNull() // 0.65: too different
    expect(matchOsmPlace('Highland Yoga.', ATLANTA, 10, datasets)?.ref).toBe('node/1')
    expect(matchOsmPlace('Old Iron Gym', ATLANTA, 10, datasets)).toBeNull() // closed
  })
})

describe('Nominatim', () => {
  const decatur = {
    lat: '33.774831',
    lon: '-84.296310',
    display_name: 'Decatur, DeKalb County, Georgia, United States',
    address: { city: 'Decatur', state: 'Georgia', 'ISO3166-2-lvl4': 'US-GA', country_code: 'us' },
  }

  function client(respond: (url: string) => unknown) {
    let clock = 0
    const sleeps: number[] = []
    const fetch = fakeFetch((url) => Response.json(respond(url)))
    const nominatim = createNominatim({
      fetch,
      contactEmail: 'team@example.org',
      baseUrl: 'https://nominatim.example.org',
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
    })
    return { nominatim, fetch, sleeps }
  }

  it('resolves launch-area cities and suburbs without a network call', async () => {
    const { nominatim, fetch } = client(() => [])
    expect(await nominatim.geocode('Atlanta, GA')).toMatchObject({ label: 'Atlanta, GA', launchAreaId: 'atlanta-ga' })
    expect(await nominatim.geocode('Dunwoody')).toMatchObject({ label: 'Dunwoody, GA', lat: 33.9462, launchAreaId: 'atlanta-ga' })
    expect(fetch.calls).toHaveLength(0)
  })

  it('geocodes other US places, rounds coordinates and detects launch-city coverage', async () => {
    const { nominatim, fetch } = client(() => [decatur])
    const place = await nominatim.geocode('Decatur, GA')
    expect(place).toEqual({ lat: 33.77, lng: -84.3, label: 'Decatur, GA', city: 'Decatur', state: 'GA', launchAreaId: 'atlanta-ga' })
    const headers = fetch.calls[0].init?.headers as Record<string, string>
    expect(headers['User-Agent']).toContain('team@example.org')
  })

  it('rejects places outside the US', async () => {
    const { nominatim } = client(() => [{ lat: '48.85', lon: '2.35', display_name: 'Paris, France', address: { city: 'Paris', country_code: 'fr' } }])
    await expect(nominatim.geocode('Paris')).rejects.toBeInstanceOf(NotInUsError)
  })

  it('refuses to call Nominatim without a contact email', async () => {
    const nominatim = createNominatim({ contactEmail: undefined, fetch: fakeFetch(() => Response.json([])) })
    await expect(nominatim.geocode('Decatur, GA')).rejects.toThrow(/OSM_CONTACT_EMAIL/)
  })

  it('returns null when nothing matches', async () => {
    const { nominatim } = client(() => [])
    expect(await nominatim.geocode('zzzz-nowhere')).toBeNull()
  })

  it('spaces requests at least 1.1 s apart and caches repeats', async () => {
    const { nominatim, fetch, sleeps } = client(() => [decatur])
    await Promise.all([nominatim.geocode('Decatur, GA'), nominatim.geocode('30030'), nominatim.geocode('Decatur, GA')])
    expect(fetch.calls).toHaveLength(2) // the repeat came from the cache
    expect(sleeps).toEqual([1100])
  })

  it('reverse-geocodes with rounded coordinates', async () => {
    const { nominatim, fetch } = client(() => decatur)
    await nominatim.reverse({ lat: 33.774831, lng: -84.29631 })
    expect(fetch.calls[0].url).toContain('lat=33.77')
    expect(fetch.calls[0].url).toContain('lon=-84.3')
  })
})
