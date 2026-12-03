/**
 * Resource Agent nodes (plan §3.2). Each node is one step call and must finish
 * within ~8 s, so searching, extracting and verifying loop over small pieces.
 */
import type { Category, Resource } from '../../schemas.ts'
import type { PageText } from '../../tools/fetch-page.ts'
import { findOsmPlaces, matchOsmPlace, nameSimilarity, normalizeName } from '../../tools/osm.ts'
import type { WebSearchResult } from '../../tools/search.ts'
import { siteDomain } from '../../tools/url-check.ts'
import type { ResourceModels } from './models.ts'
import { searchQuery } from './prompts.ts'
import { NO_USAGE, type ResourceStateType, type StoredPage } from './state.ts'
import { normalizeWebsite, verifyCandidate, type Candidate, type VerifyDeps } from './verify.ts'

export interface ResourceDeps extends VerifyDeps {
  search(query: string): Promise<WebSearchResult>
  models: ResourceModels
  now(): Date
  /** Overrides VERIFY_DEADLINE_MS (tests). */
  verifyDeadlineMs?: number
}

/** Source pages fetched per category for extraction. */
export const PAGES_PER_KIND = 3
const PAGE_CHARS = 4000
const LINKS_PER_PAGE = 60
/** New places taken from search per category. */
export const SEARCH_CANDIDATES_PER_KIND = 6
/** OSM places seeded per category beyond the number asked for (some fail checks). */
export const SEED_EXTRA = 3
/** Candidates verified per step, and how many of those may need a geocode (Nominatim: 1/s). */
export const VERIFY_BATCH = 8
export const GEOCODES_PER_STEP = 3
/** A verify step stops waiting after this long; unfinished places get one more try in a later step. */
export const VERIFY_DEADLINE_MS = 6500

const TIMED_OUT = Symbol('timed out')

/** The promise's value, or TIMED_OUT if it takes longer than `ms`. */
async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms)
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** Sites that are never a place's own website, and aren't worth fetching as sources. */
const SKIP_DOMAINS = [
  'facebook.com', 'instagram.com', 'tiktok.com', 'youtube.com', 'linkedin.com', 'x.com', 'twitter.com', 'pinterest.com',
  'reddit.com', 'nextdoor.com', 'yelp.com', 'tripadvisor.com', 'yellowpages.com', 'groupon.com', 'google.com',
  'mindbodyonline.com', 'classpass.com', 'eventbrite.com', 'meetup.com', 'psychologytoday.com', 'zocdoc.com',
]

export function isSkippedSite(url: string): boolean {
  const domain = siteDomain(url)
  return !domain || SKIP_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))
}

const lower = (kind: Category) => kind.toLowerCase()
const URL_IN_TEXT = /https?:\/\/[^\s)<>"']+/g

export function makeResourceNodes(deps: ResourceDeps) {
  return {
    /** Search queries, plus OSM places near the user when inside a launch area. */
    plan_search: (state: ResourceStateType): Partial<ResourceStateType> => {
      const { request, place } = state
      const queries = Object.fromEntries(request.categories.map((kind) => [kind, searchQuery(kind, place.label)]))
      const seeds: Candidate[] = []
      if (place.launchAreaId) {
        for (const kind of request.categories) {
          let nearby: ReturnType<typeof findOsmPlaces> = []
          try {
            nearby = findOsmPlaces(place, { radiusMiles: request.radiusMiles, category: kind }, deps.osmDatasets)
          } catch (error) {
            console.error('[resources] OSM data unavailable:', (error as Error).message)
          }
          // Places with a website first: without one they rarely pass V2.
          const ordered = [...nearby.filter((p) => p.website), ...nearby.filter((p) => !p.website)]
          for (const osm of ordered.slice(0, request.limitPerCategory + SEED_EXTRA)) {
            seeds.push({ name: osm.name, kind, website: osm.website, sources: [], osm })
          }
        }
      }
      return {
        queries,
        candidates: seeds,
        searched: 0,
        extracted: 0,
        verifiedUpTo: 0,
        results: null,
        progress: `searching ${lower(request.categories[0])}…`,
      }
    },

    /** One web search, for the next category. */
    search: async (state: ResourceStateType): Promise<Partial<ResourceStateType>> => {
      const { categories } = state.request
      const kind = categories[state.searched]
      const next = categories[state.searched + 1]
      const update: Partial<ResourceStateType> = {
        searched: state.searched + 1,
        progress: next ? `searching ${lower(next)}…` : 'reading search results…',
      }
      try {
        const result = await deps.search(state.queries[kind]!)
        update.hits = result.hits.map((hit) => ({ kind, url: hit.url, title: hit.title, citedText: hit.citedText }))
        update.summaries = { [kind]: result.summary }
        update.usage = { webSearches: result.searches, claudeCalls: 1, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens }
      } catch (error) {
        // One failed search leaves that category to OSM (in launch areas); the job goes on.
        console.error(`[resources] search failed for ${kind}:`, (error as Error).message)
      }
      return update
    },

    /** Reads the top search results, so extraction sees page text and links, not just snippets. */
    fetch_sources: async (state: ResourceStateType): Promise<Partial<ResourceStateType>> => {
      const seen = new Set<string>()
      const targets: { kind: Category; url: string }[] = []
      for (const kind of state.request.categories) {
        const picks = state.hits.filter((h) => h.kind === kind && !isSkippedSite(h.url) && !seen.has(h.url)).slice(0, PAGES_PER_KIND)
        for (const hit of picks) {
          seen.add(hit.url)
          targets.push({ kind, url: hit.url })
        }
      }
      const settled = await Promise.allSettled(targets.map((t) => deps.fetchPage(t.url)))
      const pages: StoredPage[] = []
      settled.forEach((outcome, i) => {
        if (outcome.status !== 'fulfilled') return
        const page: PageText = outcome.value
        const own = siteDomain(page.finalUrl)
        pages.push({
          kind: targets[i].kind,
          url: targets[i].url,
          title: page.title,
          text: page.text.slice(0, PAGE_CHARS),
          // Links to other sites are where list articles point to places' own websites.
          links: page.links.filter((l) => siteDomain(l.href) !== own && !isSkippedSite(l.href)).slice(0, LINKS_PER_PAGE),
          publishedTime: page.publishedTime,
        })
      })
      return { pages, progress: `finding places in ${lower(state.request.categories[0])}…` }
    },

    /** Claude lists the places in one category's material; websites must come from that material. */
    extract: async (state: ResourceStateType): Promise<Partial<ResourceStateType>> => {
      const { categories, limitPerCategory } = state.request
      const kind = categories[state.extracted]
      const next = categories[state.extracted + 1]
      const hits = state.hits.filter((h) => h.kind === kind)
      const pages = state.pages.filter((p) => p.kind === kind)
      const summary = state.summaries[kind] ?? ''
      const update: Partial<ResourceStateType> = { extracted: state.extracted + 1 }

      let places: Awaited<ReturnType<ResourceModels['extract']>>['places'] = []
      if (hits.length || pages.length) {
        try {
          const extracted = await deps.models.extract({ kind, location: state.place.label, summary, hits, pages })
          places = extracted.places
          update.usage = { ...NO_USAGE, claudeCalls: 1, ...extracted.usage }
        } catch (error) {
          console.error(`[resources] extraction failed for ${kind}:`, (error as Error).message)
        }
      }

      // Every URL the material contains. A website the model wrote that isn't here is dropped.
      const allowed = new Set<string>()
      const allow = (url: string) => {
        const domain = siteDomain(url)
        if (domain) allowed.add(domain)
      }
      hits.forEach((h) => allow(h.url))
      pages.forEach((p) => p.links.forEach((l) => allow(l.href)))
      ;[summary, ...hits.flatMap((h) => h.citedText), ...pages.map((p) => p.text)].forEach((text) => text.match(URL_IN_TEXT)?.forEach(allow))

      const cleaned = places
        .map((p) => {
          const website = normalizeWebsite(p.website)
          const usable = website && !isSkippedSite(website) && allowed.has(siteDomain(website)!) ? website : null
          return { name: p.name.trim(), website: usable, sources: p.sourceUrls.filter((u) => /^https?:\/\//.test(u)).slice(0, 3) }
        })
        .filter((p) => p.name.length > 1)
        // Places with their own website first: outside launch areas only they can be verified.
        .sort((a, b) => Number(Boolean(b.website)) - Number(Boolean(a.website)))

      // A domain given for several different places is a directory or article, not their own site.
      const namesByDomain = new Map<string, Set<string>>()
      for (const p of cleaned) if (p.website) namesByDomain.set(siteDomain(p.website)!, (namesByDomain.get(siteDomain(p.website)!) ?? new Set()).add(normalizeName(p.name)))
      for (const p of cleaned) if (p.website && namesByDomain.get(siteDomain(p.website)!)!.size > 1) p.website = null

      const existing = state.candidates.filter((c) => c.kind === kind)
      const fresh: Candidate[] = []
      for (const p of cleaned) {
        const duplicate = [...existing, ...fresh].some(
          (c) => nameSimilarity(c.name, p.name) >= 0.85 || (p.website && c.website && siteDomain(c.website) === siteDomain(p.website)),
        )
        if (!duplicate) fresh.push({ name: p.name, kind, website: p.website, sources: p.sources, osm: null })
        if (fresh.length >= Math.max(SEARCH_CANDIDATES_PER_KIND, limitPerCategory)) break
      }
      update.candidates = fresh
      const total = state.candidates.length + fresh.length
      update.progress = next ? `finding places in ${lower(next)}…` : `checking ${total} places…`
      return update
    },

    /** Runs V1–V5 on the next batch of candidates. */
    verify: async (state: ResourceStateType): Promise<Partial<ResourceStateType>> => {
      const { place, request, candidates } = state
      const batch: Candidate[] = []
      let geocodes = 0
      let i = state.verifiedUpTo
      while (i < candidates.length && batch.length < VERIFY_BATCH) {
        const c = candidates[i]
        const needsGeocode = !c.osm && !(place.launchAreaId && matchOsmPlace(c.name, place, request.radiusMiles, deps.osmDatasets))
        if (needsGeocode && geocodes >= GEOCODES_PER_STEP) break
        if (needsGeocode) geocodes++
        batch.push(c)
        i++
      }
      const ctx = {
        place,
        radiusMiles: request.radiusMiles,
        sourcePages: state.pages.map((p) => ({ url: p.url, text: p.text, publishedTime: p.publishedTime })),
        now: deps.now(),
      }
      const outcomes = await Promise.all(
        batch.map((c) =>
          withDeadline(
            verifyCandidate(c, ctx, deps).catch((error: Error) => ({ ok: false as const, rejection: { name: c.name, kind: c.kind, reason: `error: ${error.message}` } })),
            deps.verifyDeadlineMs ?? VERIFY_DEADLINE_MS,
          ),
        ),
      )
      // Places that ran out of time go to the back of the queue once; twice and they're dropped.
      const requeue = batch.filter((c, k) => outcomes[k] === TIMED_OUT && !c.retried).map((c) => ({ ...c, retried: true }))
      const settled = outcomes.flatMap((o, k) =>
        o !== TIMED_OUT ? [o] : batch[k].retried ? [{ ok: false as const, rejection: { name: batch[k].name, kind: batch[k].kind, reason: 'checks timed out twice' } }] : [],
      )
      const total = candidates.length + requeue.length
      return {
        verifiedUpTo: i,
        candidates: requeue,
        // The note is written in rank_and_write.
        verified: settled.flatMap((o) => (o.ok ? [{ ...o.resource, note: '' }] : [])),
        rejected: settled.flatMap((o) => (o.ok ? [] : [o.rejection])),
        progress: i < total ? `checking places… ${i} of ${total}` : 'writing notes…',
      }
    },

    /** De-duplicates, keeps the nearest per category, and writes each note. */
    rank_and_write: async (state: ResourceStateType): Promise<Partial<ResourceStateType>> => {
      const { categories, limitPerCategory } = state.request
      const seen = new Set<string>()
      const unique = [...state.verified]
        .sort((a, b) => a.distanceMiles - b.distanceMiles)
        .filter((r) => {
          const keys = [r.osmRef, r.website ? siteDomain(r.website) : null, `${r.kind}:${normalizeName(r.name)}`].filter(Boolean) as string[]
          if (keys.some((k) => seen.has(k))) return false
          keys.forEach((k) => seen.add(k))
          return true
        })
      const chosen = categories.flatMap((kind) => unique.filter((r) => r.kind === kind).slice(0, limitPerCategory))

      const osmTagsFor = (r: Resource) => state.candidates.find((c) => c.osm?.ref === r.osmRef)?.osm?.matchedTags ?? []
      let notes: Record<string, string> = {}
      let usage
      try {
        const written = await deps.models.notes(
          chosen.map((r) => ({ id: r.id, name: r.name, kind: r.kind, osmTags: osmTagsFor(r), tags: r.tags })),
        )
        notes = written.notes
        usage = { ...NO_USAGE, claudeCalls: 1, ...written.usage }
      } catch (error) {
        console.error('[resources] notes failed:', (error as Error).message)
      }
      const results = chosen.map((r) => ({ ...r, note: cleanNote(notes[r.id]) ?? fallbackNote(r, osmTagsFor(r)) }))
      return { results, progress: 'done', ...(usage && { usage }) }
    },
  }
}

/** A model-written note, if usable: one line, ≤ 60 characters. */
export function cleanNote(note: string | undefined): string | null {
  const text = note?.replace(/\s+/g, ' ').replace(/^["“]|["”]$/g, '').trim()
  return text && text.length <= 60 ? text : null
}

const OSM_NOTES: [RegExp, string][] = [
  [/sport=yoga/, 'Yoga studio'],
  [/sport=pilates/, 'Pilates studio'],
  [/leisure=fitness_centre/, 'Gym and fitness classes'],
  [/leisure=sports_centre/, 'Sports and recreation center'],
  [/healthcare=(psychotherapist|counselling)/, 'Counseling and therapy'],
  [/healthcare=psychologist/, 'Psychologist'],
  [/psychiatry/, 'Psychiatry practice'],
  [/amenity=social_facility/, 'Support services'],
  [/amenity=community_centre/, 'Community center'],
  [/healthcare=(dietitian|nutrition_counselling)/, 'Nutrition counseling'],
  [/amenity=marketplace/, 'Farmers market'],
  [/shop=health_food/, 'Health food store'],
  [/shop=greengrocer/, 'Fresh produce'],
]
const KIND_NOTES: Record<Category, string> = { Movement: 'Movement and fitness', Mind: 'Mental health support', Nutrition: 'Nutrition and fresh food' }

/** A plain note when the model's is missing or too long. */
export function fallbackNote(resource: Pick<Resource, 'kind' | 'tags'>, osmTags: string[]): string {
  const base = OSM_NOTES.find(([pattern]) => osmTags.some((t) => pattern.test(t)))?.[1] ?? KIND_NOTES[resource.kind]
  const tag = resource.tags[0]?.replace(/-/g, ' ')
  return tag && base.length + tag.length + 2 <= 60 ? `${base}, ${tag}` : base
}

export const afterSearch = (s: ResourceStateType) => (s.searched < s.request.categories.length ? 'search' : 'fetch_sources')
export const afterExtract = (s: ResourceStateType) => (s.extracted < s.request.categories.length ? 'extract' : 'verify')
export const afterVerify = (s: ResourceStateType) => (s.verifiedUpTo < s.candidates.length ? 'verify' : 'rank_and_write')
