import { describe, expect, it } from 'vitest'
import { buildDataset, parseGeojsonSeq, toOsmPlace } from '../data-jobs/build-osm-places.ts'
import { LAUNCH_AREAS } from '../tools/geo.ts'

const atlanta = LAUNCH_AREAS.find((area) => area.id === 'atlanta-ga')!

const feature = (properties: Record<string, string | number>, coordinates: unknown, type = 'Point') => ({
  type: 'Feature' as const,
  geometry: { type, coordinates },
  properties,
})

describe('build-osm-places', () => {
  it('converts a node with address and contact tags', () => {
    const result = toOsmPlace(
      feature(
        {
          '@type': 'node',
          '@id': 42,
          name: 'Highland Yoga',
          sport: 'yoga',
          'addr:housenumber': '1544',
          'addr:street': 'Piedmont Ave NE',
          'addr:city': 'Atlanta',
          'addr:state': 'GA',
          'addr:postcode': '30324',
          'contact:phone': '+1 404 555 0100',
          website: 'https://highlandyoga.com',
          check_date: '2026-03-01',
        },
        [-84.3528, 33.7735],
      ),
      atlanta,
    )
    expect(result).toMatchObject({
      ref: 'node/42',
      categories: ['Movement'],
      address: '1544 Piedmont Ave NE, Atlanta, GA 30324',
      phone: '+1 404 555 0100',
      website: 'https://highlandyoga.com',
      checkDate: '2026-03-01',
      closed: false,
    })
  })

  it('places a building (way) at the centre of its outline', () => {
    const square = [[[-84.39, 33.75], [-84.38, 33.75], [-84.38, 33.76], [-84.39, 33.76], [-84.39, 33.75]]]
    const result = toOsmPlace(feature({ '@type': 'way', '@id': 7, name: 'Gym', leisure: 'fitness_centre' }, square, 'Polygon'), atlanta)
    expect(result?.ref).toBe('way/7')
    expect(result?.lat).toBeCloseTo(33.754, 2)
  })

  it('drops unnamed, irrelevant and out-of-area places; flags closed ones', () => {
    expect(toOsmPlace(feature({ '@type': 'node', '@id': 1, sport: 'yoga' }, [-84.39, 33.75]), atlanta)).toBeNull()
    expect(toOsmPlace(feature({ '@type': 'node', '@id': 2, name: 'Cafe', amenity: 'cafe' }, [-84.39, 33.75]), atlanta)).toBeNull()
    expect(toOsmPlace(feature({ '@type': 'node', '@id': 3, name: 'Savannah Yoga', sport: 'yoga' }, [-81.09, 32.08]), atlanta)).toBeNull()
    // North Alpharetta is outside Atlanta's 25 miles but inside Alpharetta's own circle.
    expect(toOsmPlace(feature({ '@type': 'node', '@id': 5, name: 'Alpharetta Yoga', sport: 'yoga' }, [-84.29, 34.13]), atlanta)).not.toBeNull()
    expect(toOsmPlace(feature({ '@type': 'node', '@id': 6, name: 'Retirement Home', amenity: 'social_facility', social_facility: 'assisted_living' }, [-84.39, 33.75]), atlanta)).toBeNull()
    const closed = toOsmPlace(feature({ '@type': 'node', '@id': 4, name: 'Old Studio', sport: 'yoga', 'disused:shop': 'yes' }, [-84.39, 33.75]), atlanta)
    expect(closed?.closed).toBe(true)
  })

  it('parses GeoJSON text sequences with or without record separators', () => {
    const line = JSON.stringify(feature({ '@type': 'node', '@id': 9, name: 'A', sport: 'yoga' }, [-84.39, 33.75]))
    expect(parseGeojsonSeq(`\x1e${line}\n${line}\n\n`)).toHaveLength(2)
  })

  it('builds a dataset sorted by OSM reference', () => {
    const features = [10, 9, 100].map((id) => feature({ '@type': 'node', '@id': id, name: `Studio ${id}`, sport: 'yoga' }, [-84.39, 33.75]))
    const dataset = buildDataset(features, atlanta, '2026-11-16T06:00:00Z')
    expect(dataset.places.map((p) => p.ref)).toEqual(['node/9', 'node/10', 'node/100'])
    expect(dataset.attribution).toMatch(/OpenStreetMap contributors/)
  })
})
