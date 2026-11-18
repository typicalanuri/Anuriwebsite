import { describe, expect, it } from 'vitest'
import { classifyTags, osmiumFilterExpressions } from '../data/osm-tags.ts'
import { distanceMiles, launchCityByName, launchCityCovering, roundForPrivacy } from '../tools/geo.ts'
import { ATLANTA } from './fixtures.ts'

describe('geo', () => {
  it('measures distance in miles', () => {
    // Atlanta → Decatur is about 6 miles.
    expect(distanceMiles(ATLANTA, { lat: 33.7748, lng: -84.2963 })).toBeCloseTo(5.6, 0)
    expect(distanceMiles(ATLANTA, ATLANTA)).toBe(0)
  })

  it('rounds coordinates to 2 decimals', () => {
    expect(roundForPrivacy({ lat: 33.748995, lng: -84.387982 })).toEqual({ lat: 33.75, lng: -84.39 })
  })

  it('finds the launch city covering a point', () => {
    expect(launchCityCovering({ lat: 33.7748, lng: -84.2963 })?.id).toBe('atlanta-ga') // Decatur
    expect(launchCityCovering({ lat: 32.0809, lng: -81.0912 })).toBeNull() // Savannah
  })

  it('recognizes launch city names without geocoding', () => {
    expect(launchCityByName('  Atlanta,   GA ')?.id).toBe('atlanta-ga')
    expect(launchCityByName('Savannah, GA')).toBeNull()
  })
})

describe('osm-tags', () => {
  it('builds osmium filter expressions', () => {
    expect(osmiumFilterExpressions()).toContain('nwr/sport=yoga')
  })

  it('classifies places by their tags', () => {
    expect(classifyTags({ leisure: 'fitness_centre', sport: 'yoga', name: 'X' })).toEqual({
      categories: ['Movement'],
      matchedTags: ['leisure=fitness_centre', 'sport=yoga'],
    })
    expect(classifyTags({ amenity: 'cafe' }).categories).toEqual([])
  })
})
