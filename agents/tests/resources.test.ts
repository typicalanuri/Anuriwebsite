import { describe, expect, it, vi } from 'vitest'
import { createStepHandler } from '../../netlify/functions/resources-step.mts'
import { createResourcesHandler } from '../../netlify/functions/resources.mts'
import { memoryStore } from '../cache.ts'
import { tagsFoundIn } from '../data/resource-tags.ts'
import { resourceStepGraph, type ResourceJobOutput } from '../graphs/resources/graph.ts'
import type { ExtractedPlace, ResourceModels } from '../graphs/resources/models.ts'
import { cleanNote, fallbackNote, isSkippedSite, type ResourceDeps } from '../graphs/resources/nodes.ts'
import { contactPageUrl, extractAddress, extractPhone, isRecent, namesPlace, normalizeWebsite, usableAddress, verifyCandidate, withoutUnit } from '../graphs/resources/verify.ts'
import { getJob } from '../jobs.ts'
import { resourceCacheKey, startResources, stepResources, type ResourceServiceDeps } from '../resources.ts'
import { Resource, ResourceRequest, type Category, type ResolvedPlace } from '../schemas.ts'
import type { PageText } from '../tools/fetch-page.ts'
import { NotInUsError } from '../tools/osm.ts'
import { ATLANTA, ATLANTA_DATASET } from './fixtures.ts'

const NOW = new Date('2026-12-02T15:00:00Z')
const DATASETS = { 'atlanta-ga': ATLANTA_DATASET }

const ATLANTA_PLACE: ResolvedPlace = { ...ATLANTA, label: 'Atlanta, GA', city: 'Atlanta', state: 'GA', launchAreaId: 'atlanta-ga' }
const BOISE: ResolvedPlace = { lat: 43.62, lng: -116.2, label: 'Boise, ID', city: 'Boise', state: 'ID', launchAreaId: null }

const page = (url: string, text: string, extra: Partial<PageText> = {}): PageText => ({
  url,
  finalUrl: url,
  title: null,
  text,
  allText: text,
  publishedTime: null,
  truncated: false,
  links: [],
  ...extra,
})

/** The web as the fakes see it. */
const PAGES: Record<string, PageText> = {
  'https://highlandyoga.com/': page('https://highlandyoga.com/', 'Highland Yoga. All levels welcome. Sliding scale community classes. 1544 Piedmont Ave NE, Atlanta, GA 30324. Call (404) 555-0100.'),
  'https://best-of-atlanta.example/yoga': page(
    'https://best-of-atlanta.example/yoga',
    'Our favourite studios: Lotus Flow Yoga in Midtown, and Made Up Studio. Sweat & Soul Pilates closed its doors.',
    { links: [{ text: 'Lotus Flow Yoga', href: 'https://lotusflow.example/' }], publishedTime: '2025-01-01T00:00:00Z' },
  ),
  'https://lotusflow.example/': page('https://lotusflow.example/', 'Lotus Flow Yoga — women-owned studio. Visit us at 200 Peachtree St NW, Atlanta, GA 30303.'),
  'https://atl-therapy-news.example/': page('https://atl-therapy-news.example/', 'Peachtree Counseling opened a new group for new mothers this autumn.', {
    publishedTime: '2026-10-01T00:00:00Z',
  }),
  'https://boise-yoga.example/': page('https://boise-yoga.example/', 'River Yoga Boise. Beginners welcome. 123 Main St, Boise, ID 83702. 208-555-0199'),
  'https://far-yoga.example/': page('https://far-yoga.example/', 'Far Yoga. 9 Lake Rd, Meridian, ID 83642'),
}

const SEARCH: Partial<Record<Category, { url: string; title: string }[]>> = {
  Movement: [{ url: 'https://best-of-atlanta.example/yoga', title: 'Best yoga in Atlanta' }],
  Mind: [{ url: 'https://atl-therapy-news.example/', title: 'Atlanta therapy news' }],
}

const EXTRACTED: Partial<Record<Category, ExtractedPlace[]>> = {
  Movement: [
    { name: 'Lotus Flow Yoga', website: 'https://lotusflow.example/', sourceUrls: ['https://best-of-atlanta.example/yoga'] },
    // The model invents a website that isn't in the material: it must be dropped.
    { name: 'Made Up Studio', website: 'https://made-up.example/', sourceUrls: [] },
    // Already seeded from OSM: not added twice.
    { name: 'Highland Yoga', website: null, sourceUrls: [] },
  ],
}

function fakeDeps(overrides: Partial<ResourceDeps> = {}, extracted = EXTRACTED) {
  const models: ResourceModels = {
    extract: vi.fn(async ({ kind }) => ({ places: extracted[kind as Category] ?? [], usage: { inputTokens: 1000, outputTokens: 100 } })),
    notes: vi.fn(async (places: Parameters<ResourceModels['notes']>[0]) => ({
      notes: Object.fromEntries(places.map((p) => [p.id, p.name === 'Highland Yoga' ? 'x'.repeat(80) : `${p.kind} place you can visit`])),
      usage: { inputTokens: 500, outputTokens: 50 },
    })),
  }
  const deps: ResourceDeps = {
    search: vi.fn(async (query: string) => {
      const kind = (['Movement', 'Mind', 'Nutrition'] as Category[]).find((k) => query.toLowerCase().includes({ Movement: 'yoga', Mind: 'therap', Nutrition: 'dietitian' }[k]))!
      const hits = (SEARCH[kind] ?? []).map((h) => ({ ...h, pageAge: null, citedText: [] }))
      return { hits, summary: '', stopReason: 'end_turn', searches: 1, usage: { inputTokens: 0, outputTokens: 0, webSearchRequests: 1 } }
    }),
    fetchPage: vi.fn(async (url: string) => {
      const found = PAGES[url] ?? PAGES[`${url}/`]
      if (!found) throw new Error(`HTTP 404 for ${url}`)
      return found
    }),
    checkUrl: vi.fn(async (url: string) => ({ url, ok: Boolean(PAGES[url]), status: PAGES[url] ? 200 : 404, finalUrl: url, ms: 1 })),
    geocodeAddress: vi.fn(async (address: string) =>
      address.includes('Peachtree St') ? { lat: 33.758, lng: -84.387, label: address }
      : address.includes('Main St') ? { lat: 43.615, lng: -116.202, label: address }
      : address.includes('Meridian') ? { lat: 43.61, lng: -116.6, label: address }
      : null,
    ),
    osmDatasets: DATASETS,
    models,
    now: () => NOW,
    ...overrides,
  }
  return deps
}

async function runJob(place: ResolvedPlace, request: Partial<ResourceRequest>, deps = fakeDeps()) {
  const store = memoryStore()
  const geocoder = { geocode: async () => place, reverse: async () => place }
  const service: ResourceServiceDeps = { store, geocoder, graph: resourceStepGraph(deps), now: () => NOW.getTime() }
  const started = await startResources({ location: place.label, ...request }, service)
  if (started.status !== 'running') throw new Error(`expected a job, got ${started.status}`)
  const progress: string[] = []
  for (let i = 0; i < 40; i++) {
    const step = await stepResources(started.jobId, service)
    if (step?.status === 'running') progress.push(step.progress)
    else return { step: step!, progress, store, service, job: await getJob<unknown, ResourceJobOutput>(store, started.jobId) }
  }
  throw new Error('job did not finish')
}

describe('verification helpers', () => {
  it('finds a US street address with city, state and ZIP, verbatim', () => {
    expect(extractAddress('Find us: 1544 Piedmont Ave NE, Atlanta, GA 30324. Open daily.')).toBe('1544 Piedmont Ave NE, Atlanta, GA 30324')
    expect(extractAddress('Studio at 200 Peachtree St NW Suite 5, Atlanta, GA 30303-1234')).toBe('200 Peachtree St NW Suite 5, Atlanta, GA 30303-1234')
    expect(extractAddress('Join 300 members in our classes, Atlanta, GA')).toBeNull()
    // Full state names, and no ZIP.
    expect(extractAddress('Visit 2100 N Clark St, Chicago, Illinois today')).toBe('2100 N Clark St, Chicago, Illinois')
    expect(extractAddress('Studio: 55 Lake Ave Chicago IL. Call us.')).toBe('55 Lake Ave Chicago IL')
    // A phone number right before the address isn't part of it.
    expect(extractAddress('Call 828-505-4446 45 S French Broad Ave, Asheville, NC 28801')).toBe('45 S French Broad Ave, Asheville, NC 28801')
    // A number in the business name isn't the house number.
    expect(extractAddress('Studio 8 Pilates 3656 N. Lincoln Ave #F Chicago, IL 60613')).toBe('3656 N. Lincoln Ave #F Chicago, IL 60613')
    expect(extractAddress('Find us at 2120 W 31st St, Chicago, IL 60608')).toBe('2120 W 31st St, Chicago, IL 60608')
  })

  it('drops the suite for a second geocoding try, and finds contact pages', () => {
    expect(withoutUnit('200 Peachtree St NW, Suite 5, Atlanta, GA 30303')).toBe('200 Peachtree St NW, Atlanta, GA 30303')
    const home = page('https://calm.example/', 'Calm Counseling', {
      links: [
        { text: 'Blog', href: 'https://calm.example/blog' },
        { text: 'Get in touch', href: 'https://calm.example/contact-us' },
        { text: 'Contact the state board', href: 'https://board.example/contact' },
      ],
    })
    expect(contactPageUrl(home)).toBe('https://calm.example/contact-us')
  })

  it('finds phone numbers', () => {
    expect(extractPhone('Call (404) 555-0100 today')).toBe('(404) 555-0100')
    expect(extractPhone('tel 404.555.0100')).toBe('404.555.0100')
    expect(extractPhone('Founded 2015, 300 members')).toBeNull()
  })

  it('matches names on a page, ignoring case and punctuation, as whole words', () => {
    expect(namesPlace('Welcome to SWEAT and SOUL Pilates!', 'Sweat & Soul Pilates')).toBe(true)
    expect(namesPlace('Highland Yogalates studio', 'Highland Yoga')).toBe(false)
  })

  it('tags only from specific wording on the page, and only tags that fit the category', () => {
    expect(tagsFoundIn('Sliding-scale fees. Telehealth available. All levels.', 'Mind')).toEqual(['sliding-scale', 'telehealth'])
    expect(tagsFoundIn('Classes for all levels. Sliding scale.', 'Movement')).toEqual(['beginner-friendly', 'sliding-scale'])
    expect(tagsFoundIn('We offer all levels of care.', 'Movement')).toEqual([])
    expect(tagsFoundIn('Free parking. Feel free to call.', 'Movement')).toEqual([])
  })

  it('shows an OSM address only when it names a street', () => {
    expect(usableAddress('1393')).toBeNull()
    expect(usableAddress('77 Georgia Avenue')).toBe('77 Georgia Avenue')
    expect(usableAddress(null)).toBeNull()
  })

  it('treats pages from the last 12 months as recent', () => {
    expect(isRecent('2026-01-15', NOW)).toBe(true)
    expect(isRecent('2025-06-01', NOW)).toBe(false)
    expect(isRecent(null, NOW)).toBe(false)
  })

  it('normalizes websites and recognizes sites that are never a place’s own', () => {
    expect(normalizeWebsite('highlandyoga.com')).toBe('https://highlandyoga.com/')
    expect(normalizeWebsite('not a url')).toBeNull()
    expect(isSkippedSite('https://www.yelp.com/biz/x')).toBe(true)
    expect(isSkippedSite('https://m.facebook.com/x')).toBe(true)
    expect(isSkippedSite('https://lotusflow.example/')).toBe(false)
  })

  it('keeps model notes up to 60 characters, otherwise writes a plain one', () => {
    expect(cleanNote('"Yoga for all levels"')).toBe('Yoga for all levels')
    expect(cleanNote('x'.repeat(61))).toBeNull()
    expect(fallbackNote({ kind: 'Movement', tags: ['sliding-scale'] }, ['sport=yoga'])).toBe('Yoga studio, sliding scale')
    expect(fallbackNote({ kind: 'Mind', tags: [] }, [])).toBe('Mental health support')
  })
})

describe('verifyCandidate', () => {
  const ctx = { place: ATLANTA_PLACE, radiusMiles: 10, sourcePages: [], now: NOW }

  it('rejects an OSM place whose listed website is down (V3)', async () => {
    const osm = { ...ATLANTA_DATASET.places[0], website: 'https://gone.example', distanceMiles: 2 }
    const outcome = await verifyCandidate({ name: osm.name, kind: 'Movement', website: osm.website, sources: [], osm }, ctx, fakeDeps())
    expect(outcome).toMatchObject({ ok: false, rejection: { reason: expect.stringMatching(/^V3/) } })
  })

  it('rejects a website place whose address is outside the radius (V1b)', async () => {
    const outcome = await verifyCandidate(
      { name: 'Far Yoga', kind: 'Movement', website: 'https://far-yoga.example/', sources: [], osm: null },
      { ...ctx, place: BOISE },
      fakeDeps(),
    )
    expect(outcome).toMatchObject({ ok: false, rejection: { reason: expect.stringMatching(/outside the 10 mi radius/) } })
  })

  it('finds the address on the site’s contact page, and retries geocoding without the suite (V1b)', async () => {
    const deps = fakeDeps({
      fetchPage: vi.fn(async (url: string) =>
        url === 'https://calm.example/'
          ? page(url, 'Calm Counseling. Sliding scale fees.', { links: [{ text: 'Contact', href: 'https://calm.example/contact' }] })
          : page(url, 'Calm Counseling, 9 Main St, Suite 4, Boise, Idaho. 208-555-0123'),
      ),
      checkUrl: vi.fn(async (url: string) => ({ url, ok: true, status: 200, finalUrl: url, ms: 1 })),
      geocodeAddress: vi.fn(async (address: string) => (address.includes('Suite') ? null : { lat: 43.62, lng: -116.21, label: address })),
    })
    const outcome = await verifyCandidate({ name: 'Calm Counseling', kind: 'Mind', website: 'https://calm.example/', sources: [], osm: null }, { ...ctx, place: BOISE }, deps)
    expect(outcome).toMatchObject({
      ok: true,
      resource: { address: '9 Main St, Suite 4, Boise, Idaho', phone: '208-555-0123', tags: ['sliding-scale'], sources: ['https://calm.example/', 'https://calm.example/contact'] },
    })
    expect(deps.geocodeAddress).toHaveBeenCalledTimes(2)
  })

  it('rejects a website that doesn’t name the place (V1b)', async () => {
    const outcome = await verifyCandidate(
      { name: 'Someone Else', kind: 'Movement', website: 'https://lotusflow.example/', sources: [], osm: null },
      { ...ctx, place: BOISE },
      fakeDeps(),
    )
    expect(outcome).toMatchObject({ ok: false, rejection: { reason: 'V1b: its website does not name it' } })
  })
})

describe('resource job (Atlanta, launch area)', () => {
  it('finds, checks and ranks places through step calls', async () => {
    const { step, progress, job } = await runJob(ATLANTA_PLACE, { categories: ['Movement', 'Mind'], limitPerCategory: 3 })
    expect(step.status).toBe('done')
    if (step.status !== 'done') return
    const byName = Object.fromEntries(step.resources.map((r) => [r.name, r]))
    expect(Object.keys(byName).sort()).toEqual(['Highland Yoga', 'Lotus Flow Yoga', 'Peachtree Counseling'])
    for (const r of step.resources) expect(() => Resource.parse(r)).not.toThrow()

    // V1a with its website working; contact details from OSM; tags from its own site; note too long → plain one.
    expect(byName['Highland Yoga']).toMatchObject({
      verifiedVia: 'osm',
      address: '1544 Piedmont Ave NE, Atlanta, GA 30324',
      phone: '(404) 555-0100',
      tags: ['beginner-friendly', 'sliding-scale'],
      note: 'Yoga studio, beginner friendly',
      verification: { addressFrom: 'osm', phoneFrom: 'website', websiteOk: true },
    })
    // V1b: not in OSM, but its own site names it and shows an address near the user.
    expect(byName['Lotus Flow Yoga']).toMatchObject({
      verifiedVia: 'website',
      address: '200 Peachtree St NW, Atlanta, GA 30303',
      tags: ['women-owned'],
      sources: ['https://lotusflow.example/', 'https://best-of-atlanta.example/yoga'],
    })
    // In OSM without a website: passes V2 because a recent page names it.
    expect(byName['Peachtree Counseling'].sources).toEqual(['https://atl-therapy-news.example/'])
    expect(step.attribution).toMatch(/OpenStreetMap/)

    const { rejected, usage } = job!.result!
    expect(rejected).toEqual(
      expect.arrayContaining([
        { name: 'Sweat & Soul Pilates', kind: 'Movement', reason: 'V2: no website and no source page from the last 12 months names it' },
        { name: 'Made Up Studio', kind: 'Movement', reason: 'V1b: no website to check' },
      ]),
    )
    expect(usage).toEqual({ webSearches: 2, claudeCalls: 5, inputTokens: 2500, outputTokens: 250 })
    expect(progress.slice(0, 2)).toEqual(['searching movement…', 'searching mind…'])
    expect(progress).toContain('writing notes…')
    expect(job!.timings.map((t) => t.node)).toEqual(['plan_search', 'search', 'search', 'fetch_sources', 'extract', 'extract', 'verify', 'rank_and_write'])
  })

  it('still answers from OSM when web search fails', async () => {
    const deps = fakeDeps({ search: vi.fn(async () => Promise.reject(new Error('overloaded'))) })
    const { step } = await runJob(ATLANTA_PLACE, { categories: ['Movement'] }, deps)
    expect(step.status === 'done' && step.resources.map((r) => r.name)).toEqual(['Highland Yoga'])
  })
})

describe('verify deadline', () => {
  it('gives a place that runs out of time one more try, then drops it', async () => {
    const extracted = { Movement: [{ name: 'River Yoga Boise', website: 'https://boise-yoga.example/', sourceUrls: [] }, { name: 'Slow Studio', website: 'https://slow.example/', sourceUrls: [] }] }
    const deps = fakeDeps(
      {
        verifyDeadlineMs: 50,
        search: vi.fn(async () => ({
          hits: [
            { url: 'https://boise-yoga.example/', title: null, pageAge: null, citedText: [] },
            { url: 'https://slow.example/', title: null, pageAge: null, citedText: [] },
          ],
          summary: '',
          stopReason: 'end_turn',
          searches: 1,
          usage: { inputTokens: 0, outputTokens: 0, webSearchRequests: 1 },
        })),
        // The slow site answers (with an error) only after 200 ms, well past the 50 ms deadline.
        fetchPage: vi.fn(async (url: string) =>
          url.startsWith('https://slow') ? new Promise<PageText>((_, reject) => setTimeout(() => reject(new Error('slow')), 200)) : PAGES[url],
        ),
      },
      extracted,
    )
    const { step, job } = await runJob(BOISE, { categories: ['Movement'] }, deps)
    expect(step.status === 'done' && step.resources.map((r) => r.name)).toEqual(['River Yoga Boise'])
    expect(job!.result!.rejected).toContainEqual({ name: 'Slow Studio', kind: 'Movement', reason: 'checks timed out twice' })
    expect(job!.timings.filter((t) => t.node === 'verify')).toHaveLength(2)
  })
})

describe('resource job (outside launch areas)', () => {
  it('verifies through websites only', async () => {
    const deps = fakeDeps({
      search: vi.fn(async () => ({
        hits: [{ url: 'https://boise-yoga.example/', title: 'River Yoga Boise', pageAge: null, citedText: [] }],
        summary: '',
        stopReason: 'end_turn',
        searches: 1,
        usage: { inputTokens: 0, outputTokens: 0, webSearchRequests: 1 },
      })),
    }, { Movement: [{ name: 'River Yoga Boise', website: 'https://boise-yoga.example/', sourceUrls: [] }] })
    const { step } = await runJob(BOISE, { categories: ['Movement'] }, deps)
    expect(step.status === 'done' && step.resources).toEqual([
      expect.objectContaining({ name: 'River Yoga Boise', verifiedVia: 'website', phone: '208-555-0199', tags: ['beginner-friendly'] }),
    ])
    expect(step.status === 'done' && step.attribution).toBeNull()
  })
})

describe('resource service', () => {
  const geocoder = (place: ResolvedPlace | null | Error) => ({
    geocode: vi.fn(async () => {
      if (place instanceof Error) throw place
      return place
    }),
    reverse: vi.fn(async () => (place instanceof Error ? Promise.reject(place) : place)),
  })

  it('serves cached results after a job finishes, and shares a running job', async () => {
    const { store, service } = await runJob(ATLANTA_PLACE, { categories: ['Movement'] })
    const again = await startResources({ location: 'Atlanta, GA', categories: ['Movement'] }, service)
    expect(again).toMatchObject({ status: 'done', cached: true, location: 'Atlanta, GA' })

    const other = { ...service, store: memoryStore() }
    const a = await startResources({ location: 'Atlanta, GA' }, other)
    const b = await startResources({ location: 'Atlanta, GA' }, other)
    expect(a.status === 'running' && b.status === 'running' && a.jobId === b.jobId).toBe(true)
    expect(store).toBeDefined()
  })

  it('keeps exact coordinates out of the job', async () => {
    const store = memoryStore()
    const service = { store, geocoder: geocoder(ATLANTA_PLACE), graph: resourceStepGraph(fakeDeps()) }
    const started = await startResources({ lat: 33.74912, lng: -84.38812 }, service)
    const job = await getJob(store, (started as { jobId: string }).jobId)
    expect(JSON.stringify(job)).not.toContain('33.74912')
    expect(job?.input).toMatchObject({ request: { location: 'Atlanta, GA' } })
    expect(service.geocoder.reverse).toHaveBeenCalledWith({ lat: 33.74912, lng: -84.38812 })
  })

  it('reports invalid requests, places outside the US and unknown places', async () => {
    const store = memoryStore()
    expect(await startResources({}, { store })).toMatchObject({ status: 'failed', error: 'invalid_request' })
    expect(await startResources({ location: 'Paris' }, { store, geocoder: geocoder(new NotInUsError('Paris, France')) })).toMatchObject({ error: 'not_us' })
    expect(await startResources({ location: 'Nowhere' }, { store, geocoder: geocoder(null) })).toMatchObject({ error: 'not_found' })
    expect(await startResources({ location: 'X' + 'y'.repeat(5) }, { store, geocoder: geocoder(new Error('HTTP 503')) })).toMatchObject({ error: 'geocoding_unavailable' })
  })

  it('caches by ~5 km cell and options, not by exact point', () => {
    const r = ResourceRequest.parse({ location: 'Atlanta' })
    // Downtown Atlanta sits on a cell edge: a point ~1 km south-west shares its cell.
    expect(resourceCacheKey(ATLANTA_PLACE, r)).toBe(resourceCacheKey({ ...ATLANTA_PLACE, lat: 33.74, lng: -84.4 }, r))
    expect(resourceCacheKey(ATLANTA_PLACE, r)).toBe('resources:djgzz:Mind,Movement,Nutrition:10mi:5')
    expect(resourceCacheKey(ATLANTA_PLACE, { ...r, radiusMiles: 5 })).not.toBe(resourceCacheKey(ATLANTA_PLACE, r))
  })
})

describe('resource endpoints', () => {
  const service = () => ({
    store: memoryStore(),
    geocoder: { geocode: async () => ATLANTA_PLACE, reverse: async () => ATLANTA_PLACE },
    graph: resourceStepGraph(fakeDeps()),
  })
  const post = (body: unknown) => new Request('http://localhost/api/resources', { method: 'POST', body: JSON.stringify(body) })

  it('starts a job with 202, then steps it to the results', async () => {
    const deps = service()
    const start = await createResourcesHandler(() => deps)(post({ location: 'Atlanta, GA', categories: ['Movement'] }))
    expect(start.status).toBe(202)
    const { jobId } = (await start.json()) as { jobId: string }
    const step = createStepHandler(() => deps)
    let body: { status: string } = { status: 'running' }
    for (let i = 0; i < 20 && body.status === 'running'; i++) body = (await (await step(new Request('http://x', { method: 'POST' }), { params: { jobId } })).json()) as { status: string }
    expect(body).toMatchObject({ status: 'done', location: 'Atlanta, GA' })
  })

  it('answers bad input and unknown jobs with clear errors', async () => {
    const deps = service()
    expect((await createResourcesHandler(() => deps)(new Request('http://x', { method: 'POST', body: 'nope' }))).status).toBe(400)
    expect((await createResourcesHandler(() => deps)(post({ radiusMiles: 5 }))).status).toBe(400)
    const step = createStepHandler(() => deps)
    expect((await step(new Request('http://x', { method: 'POST' }), { params: { jobId: '../etc' } })).status).toBe(404)
    expect((await step(new Request('http://x', { method: 'POST' }), { params: { jobId: '00000000-0000-4000-8000-000000000000' } })).status).toBe(404)
  })

  it('reports places outside the US with 422', async () => {
    const deps = { store: memoryStore(), geocoder: { geocode: async () => Promise.reject(new NotInUsError('Paris')), reverse: async () => null } }
    const res = await createResourcesHandler(() => deps)(post({ location: 'Paris' }))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ error: 'not_us', message: 'anuri only covers the US for now.' })
  })
})
