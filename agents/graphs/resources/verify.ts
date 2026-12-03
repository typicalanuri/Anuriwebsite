/**
 * Verification (plan §3.4). Plain code, no LLM: a candidate is shown only if every
 * hard check passes. Contact details come from OSM or verbatim from the place's own
 * website (V5), never from model output.
 *
 *   V1a  in a launch area, the place is in the OSM data (name ≥ 0.85 similar, within the radius)
 *   V1b  otherwise: its own site works, names it, shows a street address, and that
 *        address geocodes to within the radius
 *   V2   not marked closed, and either the site works or a source page from the last
 *        12 months names it
 *   V3   a listed website answers
 *   V4   tags only from wording on its own site (resource-tags.ts)
 *   V5   address/phone from OSM or verbatim site text
 */
import { tagsFoundIn } from '../../data/resource-tags.ts'
import type { Category, LatLng, OsmDataset, Rejection, Resource, ResolvedPlace } from '../../schemas.ts'
import type { PageText } from '../../tools/fetch-page.ts'
import { distanceMiles } from '../../tools/geo.ts'
import { matchOsmPlace, normalizeName, type NearbyPlace } from '../../tools/osm.ts'
import { siteDomain, type UrlCheck } from '../../tools/url-check.ts'

/** A place that might be shown: seeded from OSM, or extracted from search results. */
export interface Candidate {
  name: string
  kind: Category
  website: string | null
  /** Search results or pages that named it. */
  sources: string[]
  /** Set for places seeded from the OSM data. */
  osm: NearbyPlace | null
  /** Set when its first check ran out of time and it was queued again. */
  retried?: boolean
}

/** A source page we fetched, used for V2's "recent page names it". */
export interface SourcePage {
  url: string
  text: string
  publishedTime: string | null
}

export interface VerifyDeps {
  fetchPage(url: string): Promise<PageText>
  checkUrl(url: string): Promise<UrlCheck>
  geocodeAddress(address: string): Promise<(LatLng & { label: string }) | null>
  osmDatasets: Record<string, OsmDataset>
}

export interface VerifyContext {
  place: ResolvedPlace
  radiusMiles: number
  sourcePages: SourcePage[]
  now: Date
}

export type VerifyOutcome = { ok: true; resource: Omit<Resource, 'note'> } | { ok: false; rejection: Rejection }

const SUFFIXES =
  'Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Parkway|Pkwy|Highway|Hwy|Court|Ct|Place|Pl|Circle|Cir|Terrace|Ter|Trail|Trl|Square|Sq|Pike|Row|Loop|Plaza|Plz|Crossing|Xing|Point|Pt'
const DIRECTION = '(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West|Northeast|Northwest|Southeast|Southwest)'
/** "1544 Piedmont Ave NE, Suite 200, Atlanta, GA 30324": number, street, suffix, optional unit, city, state, ZIP. */
const STATE_NAMES =
  'Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|District of Columbia|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming'
const UNIT = '(?:Suite|Ste|Unit|Bldg|Building|Floor|Fl|#)\\.?\\s*[A-Za-z0-9-]+'
/**
 * "1544 Piedmont Ave NE, Suite 200, Atlanta, GA 30324": number, street, suffix, optional
 * unit, city, then a state (code or full name) with an optional ZIP.
 */
const ADDRESS = new RegExp(
  // Not preceded by a digit or dash, so a phone number's last digits aren't taken as a house number.
  // The street name can't contain another multi-digit number ("Studio 8 Pilates 3656 N Lincoln Ave" starts at 3656).
  `(?<![\\d-])\\b\\d{1,6}\\s+(?:${DIRECTION}\\.?\\s+)?(?:(?!\\b\\d{2,}\\s)[A-Za-z0-9.'’ -]){1,40}?\\s(?:${SUFFIXES})\\.?(?:\\s+${DIRECTION}\\.?)?` +
    `(?:,?\\s*${UNIT})?` +
    `,?\\s+[A-Za-z][A-Za-z .'-]{1,30}?,?\\s+(?:[A-Z]{2}|${STATE_NAMES})\\b(?:\\s+\\d{5}(?:-\\d{4})?\\b)?`,
)
const UNIT_PART = new RegExp(`,?\\s*${UNIT}`, 'i')

/** The address without its suite or unit, which geocoders often can't match. */
export const withoutUnit = (address: string) => address.replace(UNIT_PART, '').replace(/\s+/g, ' ').trim()

/** Same-site links likely to show the address: contact, location, visit, about. */
const CONTACT_LINK = /\b(contact|location|locations|visit|find us|directions|about)\b/i

/** A same-site contact or location page linked from the page, if any. */
export function contactPageUrl(page: PageText): string | null {
  const own = siteDomain(page.finalUrl)
  const link = page.links.find((l) => siteDomain(l.href) === own && l.href !== page.finalUrl && (CONTACT_LINK.test(l.text) || CONTACT_LINK.test(new URL(l.href).pathname.replace(/[-_/]/g, ' '))))
  return link?.href ?? null
}
const PHONE = /(?:\+?1[\s.-]?)?\(?\b[2-9]\d{2}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/

/** The first US street address with city, state and ZIP, verbatim from the text. */
export function extractAddress(text: string): string | null {
  return ADDRESS.exec(text)?.[0].replace(/\s+/g, ' ').trim() ?? null
}

export function extractPhone(text: string): string | null {
  return PHONE.exec(text)?.[0].trim() ?? null
}

/** The page names the place (case, punctuation and "&"/"and" ignored). */
export function namesPlace(text: string, name: string): boolean {
  const wanted = normalizeName(name)
  return wanted.length > 2 && ` ${normalizeName(text)} `.includes(` ${wanted} `)
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000

export function isRecent(published: string | null, now: Date): boolean {
  const time = published ? Date.parse(published) : NaN
  return Number.isFinite(time) && now.getTime() - time <= YEAR_MS && time <= now.getTime() + 86_400_000
}

/** Adds https:// to bare domains; null for anything that isn't a usable web address. */
export function normalizeWebsite(raw: string | null): string | null {
  if (!raw) return null
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    const url = new URL(withScheme)
    return url.hostname.includes('.') ? url.toString() : null
  } catch {
    return null
  }
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** An OSM address is only shown if it names a street: some entries hold just a house number. */
export function usableAddress(address: string | null): string | null {
  return address && /\d/.test(address) && /[A-Za-z]{3,}/.test(address) ? address : null
}

/** Runs V1–V5 for one candidate. Network: one page fetch, one URL check, at most one geocode. */
export async function verifyCandidate(candidate: Candidate, ctx: VerifyContext, deps: VerifyDeps): Promise<VerifyOutcome> {
  const reject = (reason: string): VerifyOutcome => ({ ok: false, rejection: { name: candidate.name, kind: candidate.kind, reason } })
  const inLaunchArea = ctx.place.launchAreaId !== null

  // V1a: seeded from OSM, or matched to it by name in a launch area.
  const matched = candidate.osm ? null : inLaunchArea ? matchOsmPlace(candidate.name, ctx.place, ctx.radiusMiles, deps.osmDatasets) : null
  const osm = candidate.osm ?? matched
  const similarity = candidate.osm ? 1 : (matched?.similarity ?? null)

  // V3: OSM's website wins over one found in search results (domain check).
  const website = normalizeWebsite(osm?.website ?? candidate.website)
  let page: PageText | null = null
  let websiteOk: boolean | null = null
  if (website) {
    const [fetched, checked] = await Promise.allSettled([deps.fetchPage(website), deps.checkUrl(website)])
    page = fetched.status === 'fulfilled' ? fetched.value : null
    websiteOk = page !== null || (checked.status === 'fulfilled' && checked.value.ok)
  }
  const siteText = page ? `${page.title ?? ''} ${page.text}` : ''
  const sources = [...new Set([...(website ? [website] : []), ...candidate.sources])]
  const checkedAt = ctx.now.toISOString()
  const id = osm?.ref ?? (website ? siteDomain(website) : null) ?? normalizeName(candidate.name).replace(/ /g, '-')

  if (osm) {
    if (osm.closed) return reject('V2: marked closed in OSM')
    if (website && !websiteOk) return reject('V3: listed website does not answer')
    if (!website) {
      const recent = ctx.sourcePages.find((p) => isRecent(p.publishedTime, ctx.now) && namesPlace(p.text, osm.name))
      if (!recent) return reject('V2: no website and no source page from the last 12 months names it')
      sources.push(recent.url)
    }
    const siteAddress = page ? extractAddress(page.allText) : null
    const sitePhone = page ? extractPhone(page.allText) : null
    return {
      ok: true,
      resource: {
        id,
        name: osm.name,
        kind: candidate.kind,
        address: usableAddress(osm.address) ?? siteAddress,
        lat: osm.lat,
        lng: osm.lng,
        distanceMiles: round1(distanceMiles(ctx.place, osm)),
        website,
        phone: osm.phone ?? sitePhone,
        tags: tagsFoundIn(siteText, candidate.kind),
        sources: [...new Set(sources)],
        osmRef: osm.ref,
        verifiedVia: 'osm',
        verification: {
          via: 'osm',
          osmRef: osm.ref,
          nameSimilarity: similarity === null ? null : Math.round(similarity * 100) / 100,
          websiteOk,
          nameOnSite: page ? namesPlace(siteText, osm.name) : null,
          addressFrom: usableAddress(osm.address) ? 'osm' : siteAddress ? 'website' : null,
          phoneFrom: osm.phone ? 'osm' : sitePhone ? 'website' : null,
          checkedAt,
        },
        verifiedAt: checkedAt,
      },
    }
  }

  // V1b: the website path. The address may be on the home page or its contact page.
  if (!website) return reject('V1b: no website to check')
  if (!websiteOk || !page) return reject('V3: website does not answer')
  const pages: PageText[] = [page]
  let address = extractAddress(page.allText)
  if (!address) {
    const contactUrl = contactPageUrl(page)
    const contact = contactUrl ? await deps.fetchPage(contactUrl).catch(() => null) : null
    if (contact) {
      pages.push(contact)
      address = extractAddress(contact.allText)
    }
  }
  const allSiteText = pages.map((p) => `${p.title ?? ''} ${p.allText}`).join(' ')
  if (!namesPlace(allSiteText, candidate.name)) return reject('V1b: its website does not name it')
  if (!address) return reject('V1b: no street address on its website')
  const located = (await deps.geocodeAddress(address)) ?? (withoutUnit(address) !== address ? await deps.geocodeAddress(withoutUnit(address)) : null)
  if (!located) return reject('V1b: address could not be located')
  const distance = round1(distanceMiles(ctx.place, located))
  if (distance > ctx.radiusMiles) return reject(`V1b: ${distance} mi away, outside the ${ctx.radiusMiles} mi radius`)
  const phone = pages.map((p) => extractPhone(p.allText)).find(Boolean) ?? null
  for (const p of pages.slice(1)) sources.push(p.finalUrl)
  return {
    ok: true,
    resource: {
      id,
      name: candidate.name,
      kind: candidate.kind,
      address,
      lat: located.lat,
      lng: located.lng,
      distanceMiles: distance,
      website,
      phone,
      tags: tagsFoundIn(siteText, candidate.kind),
      sources: [...new Set(sources)],
      osmRef: null,
      verifiedVia: 'website',
      verification: {
        via: 'website',
        osmRef: null,
        nameSimilarity: null,
        websiteOk: true,
        nameOnSite: true,
        addressFrom: 'website',
        phoneFrom: phone ? 'website' : null,
        checkedAt,
      },
      verifiedAt: checkedAt,
    },
  }
}
