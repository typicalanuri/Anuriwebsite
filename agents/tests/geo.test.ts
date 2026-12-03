import { describe, expect, it } from 'vitest'
import { classifyTags, osmiumFilterExpressions } from '../data/osm-tags.ts'
import { distanceMiles, geohash, launchAreaCovering, localityByName, roundForPrivacy } from '../tools/geo.ts'
import { ATLANTA } from './fixtures.ts'

describe('geo', () => {
  it('computes geohashes (reference example from the geohash spec)', () => {
    expect(geohash({ lat: 57.64911, lng: 10.40744 }, 11)).toBe('u4pruydqqvj')
    expect(geohash(ATLANTA)).toBe('djgzz')
  })

  it('measures distance in miles', () => {
    // Atlanta → Decatur is about 6 miles.
    expect(distanceMiles(ATLANTA, { lat: 33.7748, lng: -84.2963 })).toBeCloseTo(5.6, 0)
    expect(distanceMiles(ATLANTA, ATLANTA)).toBe(0)
  })

  it('rounds coordinates to 2 decimals', () => {
    expect(roundForPrivacy({ lat: 33.748995, lng: -84.387982 })).toEqual({ lat: 33.75, lng: -84.39 })
  })

  it('finds the launch area covering a point, including the northern suburbs', () => {
    expect(launchAreaCovering({ lat: 33.7748, lng: -84.2963 })?.id).toBe('atlanta-ga') // Decatur
    expect(launchAreaCovering({ lat: 34.13, lng: -84.29 })?.id).toBe('atlanta-ga') // north Alpharetta, 26.9 mi out
    expect(launchAreaCovering({ lat: 32.0809, lng: -81.0912 })).toBeNull() // Savannah
  })

  it('recognizes launch-area cities and suburbs by name, each with its own centre', () => {
    expect(localityByName('  Atlanta,   GA ')?.locality.name).toBe('Atlanta')
    const roswell = localityByName('Roswell, GA')
    expect(roswell?.area.id).toBe('atlanta-ga')
    expect(roswell?.locality).toMatchObject({ name: 'Roswell', lat: 34.0232 })
    expect(localityByName('Roswell')).toBeNull() // ambiguous: Roswell, NM is better known
    expect(localityByName('Savannah, GA')).toBeNull()
  })
})

describe('osm-tags', () => {
  it('builds osmium filter expressions without parks', () => {
    expect(osmiumFilterExpressions()).toContain('nwr/sport=yoga')
    expect(osmiumFilterExpressions()).not.toContain('nwr/leisure=park')
  })

  it('keeps only support-service social facilities', () => {
    expect(classifyTags({ amenity: 'social_facility', 'social_facility:for': 'women;abused' }).categories).toEqual(['Mind'])
    expect(classifyTags({ amenity: 'social_facility', social_facility: 'outreach' }).categories).toEqual(['Mind'])
    expect(classifyTags({ amenity: 'social_facility', social_facility: 'assisted_living', 'social_facility:for': 'senior' }).categories).toEqual([])
    expect(classifyTags({ amenity: 'social_facility', social_facility: 'nursing_home' }).categories).toEqual([])
  })

  it('counts psychiatrists but not other doctors', () => {
    expect(classifyTags({ healthcare: 'doctor', 'healthcare:speciality': 'psychiatry' })).toEqual({
      categories: ['Mind'],
      matchedTags: ['healthcare=doctor+psychiatry'],
    })
    expect(classifyTags({ healthcare: 'doctor', 'healthcare:speciality': 'general' }).categories).toEqual([])
    expect(classifyTags({ leisure: 'park', name: 'Piedmont Park' }).categories).toEqual([])
  })

  it('classifies places by their tags', () => {
    expect(classifyTags({ leisure: 'fitness_centre', sport: 'yoga', name: 'X' })).toEqual({
      categories: ['Movement'],
      matchedTags: ['leisure=fitness_centre', 'sport=yoga'],
    })
    expect(classifyTags({ amenity: 'cafe' }).categories).toEqual([])
  })
})
