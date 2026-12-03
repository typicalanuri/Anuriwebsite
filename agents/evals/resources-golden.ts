/**
 * resources-golden eval (plan §7), Phase 3 set: the Atlanta launch area, 5 other US
 * cities, and one non-US input. Each city runs as a real job through the step
 * runner (real web search, page fetches, Nominatim, Claude), then every shown
 * resource is re-checked independently of the agent:
 *
 *   V1  OSM: the entry exists, isn't closed, is within the radius.
 *       Website: the live page still names it and shows its address; its point is within the radius.
 *   V2  not closed, and its site answers or a recent source named it
 *   V3  a listed website answers now
 *   V5  address and phone match OSM, or appear verbatim on its own site
 *
 * Targets (Phase 3): ≥ 95% of shown resources pass V1–V3, 0 contact details of
 * unknown origin, no step over 8 s.
 *
 * Spends Claude credits (web search + tokens), so it only runs with --confirm:
 *   npm run eval:resources -- --confirm            (all 6 cities)
 *   npm run eval:resources -- --confirm --only "Atlanta, GA"
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { memoryStore } from '../cache.ts'
import { agentsConfig } from '../config.ts'
import { OSM_DATASETS } from '../data/osm-places/index.ts'
import { defaultResourceDeps, resourceStepGraph, type ResourceJobInput, type ResourceJobOutput } from '../graphs/resources/graph.ts'
import { extractAddress, namesPlace } from '../graphs/resources/verify.ts'
import { getJob } from '../jobs.ts'
import { startResources, stepResources } from '../resources.ts'
import type { Resource } from '../schemas.ts'
import { fetchPageText } from '../tools/fetch-page.ts'
import { distanceMiles } from '../tools/geo.ts'
import { checkUrl, siteDomain } from '../tools/url-check.ts'

const US_LOCATIONS = ['Atlanta, GA', 'Chicago, IL', 'Denver, CO', 'Columbus, OH', 'Asheville, NC', 'Bozeman, MT']
const NON_US = 'Toronto, Canada'
const RADIUS = 10
const STEP_LIMIT_MS = 8000
const TARGET = 0.95
// Claude Sonnet 5.5 and web search prices (platform.claude.com/docs/en/about-claude/pricing, 2026-12-02).
const PRICE = { inputPerMTok: 2, outputPerMTok: 10, perSearch: 0.01 }
const EST_COST_PER_CITY = 0.25

const args = process.argv.slice(2)
const onlyArg = args.indexOf('--only')
const locations = onlyArg >= 0 ? [args[onlyArg + 1]] : US_LOCATIONS
if (!args.includes('--confirm')) {
  console.log(`This runs ${locations.length} real resource job(s): about $${(locations.length * EST_COST_PER_CITY).toFixed(2)} in Claude credits.`)
  console.log('Re-run with --confirm to go ahead:  npm run eval:resources -- --confirm')
  process.exit(0)
}
if (!agentsConfig.claudeApiKey) throw new Error('CLAUDE_API_KEY is not set (put it in .env.local)')
if (!agentsConfig.osmContactEmail) throw new Error('OSM_CONTACT_EMAIL is not set (put it in .env.local)')

interface Check {
  resource: Resource
  v1: boolean
  v2: boolean
  v3: boolean
  /** Contact details whose origin couldn't be confirmed (V5). */
  unknownContact: string[]
  notes: string[]
}

interface CityRow {
  location: string
  launchArea: boolean
  status: string
  error?: string
  checks: Check[]
  rejected: number
  /** Rejection reasons with counts, e.g. "V1b: no street address on its website" → 7. */
  rejectedBy: Record<string, number>
  rejections: { name: string; kind: string; reason: string }[]
  candidates: number
  steps: number
  slowest: { node: string; ms: number } | null
  overLimit: number
  /** Wall-clock time of each step call, including store reads and writes. */
  callMs: number[]
  totalSeconds: number
  cost: number
  webSearches: number
}

const osmPlaces = new Map(Object.values(OSM_DATASETS).flatMap((d) => d.places.map((p) => [p.ref, p] as const)))

async function recheck(r: Resource, center: { lat: number; lng: number }): Promise<Check> {
  const notes: string[] = []
  const unknownContact: string[] = []
  const site = r.website ? await fetchPageText(r.website, { timeoutMs: 8000 }).catch((e: Error) => (notes.push(`site: ${e.message}`), null)) : null
  const siteOk = r.website ? site !== null || (await checkUrl(r.website, { timeoutMs: 8000 })).ok : null
  // The site's own pages among the sources (e.g. its contact page) count as "its site" too.
  const domain = r.website ? siteDomain(r.website) : null
  const extra = await Promise.all(
    r.sources.filter((u) => u !== r.website && domain && siteDomain(u) === domain).map((u) => fetchPageText(u, { timeoutMs: 8000 }).catch(() => null)),
  )
  const sitePages = [site, ...extra].filter((p) => p !== null)
  const siteText = sitePages.map((p) => `${p.title ?? ''} ${p.allText}`).join(' ')
  const withinRadius = distanceMiles(center, r) <= RADIUS + 0.05

  let v1: boolean
  let closed = false
  const osm = r.osmRef ? osmPlaces.get(r.osmRef) : undefined
  if (r.verifiedVia === 'osm') {
    closed = Boolean(osm?.closed)
    v1 = Boolean(osm) && !closed && withinRadius
    if (!osm) notes.push('OSM entry not found')
  } else {
    v1 = sitePages.length > 0 && namesPlace(siteText, r.name) && Boolean(r.address && siteText.replace(/\s+/g, ' ').includes(r.address)) && withinRadius
    if (!v1) notes.push('site no longer shows name + address, or outside radius')
  }
  const recentSource = r.sources.some((s) => s !== r.website)
  const v2 = !closed && (siteOk === true || (siteOk === null && recentSource))
  const v3 = siteOk !== false

  // V5: every address and phone must match OSM or appear verbatim on its own site.
  const fromOsm = (field: 'address' | 'phone') => osm?.[field] === r[field]
  const onSite = (value: string) => siteText.replace(/\s+/g, ' ').includes(value)
  if (r.address && !fromOsm('address') && !onSite(r.address)) unknownContact.push(`address "${r.address}"`)
  if (r.phone && !fromOsm('phone') && !onSite(r.phone)) unknownContact.push(`phone "${r.phone}"`)
  if (sitePages.length && r.verifiedVia === 'website' && !sitePages.some((p) => extractAddress(p.allText))) notes.push('no address found on re-fetch')
  return { resource: r, v1, v2, v3, unknownContact, notes }
}

async function runCity(location: string): Promise<CityRow> {
  const started = performance.now()
  const store = memoryStore()
  const graphDeps = defaultResourceDeps()
  const service = { store, graph: resourceStepGraph(graphDeps) }
  const row: CityRow = {
    location, launchArea: false, status: 'failed', checks: [], rejected: 0, rejectedBy: {}, rejections: [], candidates: 0, steps: 0,
    slowest: null, overLimit: 0, callMs: [], totalSeconds: 0, cost: 0, webSearches: 0,
  }

  const start = await startResources({ location, radiusMiles: RADIUS }, service)
  if (start.status !== 'running') {
    row.status = start.status
    if (start.status === 'failed') row.error = `${start.error}: ${start.message}`
    return row
  }
  let result: Awaited<ReturnType<typeof stepResources>> = null
  for (let i = 0; i < 100; i++) {
    const t = performance.now()
    result = await stepResources(start.jobId, service)
    row.callMs.push(Math.round(performance.now() - t))
    process.stdout.write(`\r  ${location}: step ${i + 1} ${result?.status === 'running' ? result.progress : result?.status}`.padEnd(70))
    if (!result || result.status !== 'running') break
  }
  process.stdout.write('\n')
  const job = await getJob<ResourceJobInput, ResourceJobOutput>(store, start.jobId)
  row.totalSeconds = Math.round(performance.now() - started) / 1000
  row.status = result?.status ?? 'missing'
  row.steps = job?.timings.length ?? 0
  row.launchArea = Boolean(job?.input.place.launchAreaId)
  row.slowest = job?.timings.reduce<{ node: string; ms: number } | null>((max, t) => (!max || t.ms > max.ms ? t : max), null) ?? null
  row.overLimit = job?.timings.filter((t) => t.ms > STEP_LIMIT_MS).length ?? 0
  if (result?.status === 'failed') row.error = result.error
  if (job?.result) {
    const { usage, rejected, candidates } = job.result
    row.rejected = rejected.length
    row.rejections = rejected
    for (const r of rejected) {
      const reason = r.reason.replace(/[\d.]+ mi away/, 'N mi away')
      row.rejectedBy[reason] = (row.rejectedBy[reason] ?? 0) + 1
    }
    row.candidates = candidates
    row.webSearches = usage.webSearches
    row.cost = (usage.inputTokens * PRICE.inputPerMTok + usage.outputTokens * PRICE.outputPerMTok) / 1e6 + usage.webSearches * PRICE.perSearch
    for (const r of job.result.results.resources) row.checks.push(await recheck(r, job.input.place))
  }
  return row
}

const passes = (c: Check) => c.v1 && c.v2 && c.v3
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}%` : 'n/a')
const cell = (s: string) => s.replace(/\|/g, '\\|')

console.log(`resources-golden: ${locations.length} US location(s) + 1 non-US check`)
const rows: CityRow[] = []
for (const location of locations) rows.push(await runCity(location))

const nonUs = await startResources({ location: NON_US }, { store: memoryStore() })
const nonUsOk = nonUs.status === 'failed' && nonUs.error === 'not_us'

const all = rows.flatMap((r) => r.checks)
const metro = rows.filter((r) => r.launchArea).flatMap((r) => r.checks)
const other = rows.filter((r) => !r.launchArea).flatMap((r) => r.checks)
const passed = all.filter(passes).length
const unknownContacts = all.reduce((n, c) => n + c.unknownContact.length, 0)
const overLimit = rows.reduce((n, r) => n + r.overLimit, 0)
const slowest = rows.map((r) => r.slowest).filter(Boolean).sort((a, b) => b!.ms - a!.ms)[0]
const rate = all.length ? passed / all.length : 0
const met = rate >= TARGET && unknownContacts === 0 && overLimit === 0 && nonUsOk && rows.every((r) => r.status === 'done')

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = new URL('./results/', import.meta.url)
await mkdir(outDir, { recursive: true })
const report = [
  `# resources-golden, ${new Date().toISOString()}`,
  '',
  `Model: ${agentsConfig.modelFast} · radius ${RADIUS} mi · ${locations.length} US location(s)`,
  '',
  `**V1–V3 pass: ${pct(passed, all.length)}** (${passed}/${all.length}, target ${TARGET * 100}%) · Atlanta metro ${pct(metro.filter(passes).length, metro.length)} (${metro.length}) · other cities ${pct(other.filter(passes).length, other.length)} (${other.length})`,
  `V1a (OSM) vs V1b (website) in the metro: ${metro.filter((c) => c.resource.verifiedVia === 'osm').length} / ${metro.filter((c) => c.resource.verifiedVia === 'website').length}`,
  `Contact details of unknown origin: **${unknownContacts}** (target 0) · steps over ${STEP_LIMIT_MS / 1000} s: **${overLimit}** (target 0) · slowest step: ${slowest ? `${slowest.node} ${(slowest.ms / 1000).toFixed(1)} s` : 'n/a'}`,
  `Non-US input ("${NON_US}"): ${nonUsOk ? 'rejected with the US-only message ✓' : `NOT rejected (${JSON.stringify(nonUs).slice(0, 120)})`}`,
  `Total cost: $${rows.reduce((n, r) => n + r.cost, 0).toFixed(2)} · web searches: ${rows.reduce((n, r) => n + r.webSearches, 0)}`,
  `**Targets: ${met ? 'MET' : 'NOT MET'}**`,
  '',
  '| Location | Status | Shown | Pass V1–V3 | Candidates → rejected | Steps | Slowest step | Slowest call | Total | Cost |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.location}${r.launchArea ? ' (launch area)' : ''} | ${r.status}${r.error ? `: ${cell(r.error)}` : ''} | ${r.checks.length} | ${pct(r.checks.filter(passes).length, r.checks.length)} | ${r.candidates} → ${r.rejected} | ${r.steps} | ${r.slowest ? `${r.slowest.node} ${(r.slowest.ms / 1000).toFixed(1)} s` : ''} | ${r.callMs.length ? `${(Math.max(...r.callMs) / 1000).toFixed(1)} s` : ''} | ${r.totalSeconds.toFixed(0)} s | $${r.cost.toFixed(3)} |`,
  ),
  '',
  '## Why candidates were rejected',
  '',
  ...rows.map((r) => `- **${r.location}:** ${Object.entries(r.rejectedBy).sort((a, b) => b[1] - a[1]).map(([reason, n]) => `${reason} (${n})`).join(' · ') || 'none'}`),
  '',
  '## Shown resources',
  '',
  'Spot-check: mark any row where the place is not real, not open, or not a wellness resource.',
  '',
  '| Location | Kind | Name | Via | Dist. | Address | Phone | Tags | Note | V1 | V2 | V3 | Problems |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.flatMap((row) =>
    row.checks.map(({ resource: r, v1, v2, v3, unknownContact, notes }) =>
      `| ${row.location} | ${r.kind} | ${cell(r.name)} | ${r.verifiedVia} | ${r.distanceMiles} | ${cell(r.address ?? '')} | ${cell(r.phone ?? '')} | ${r.tags.join(', ')} | ${cell(r.note)} | ${v1 ? '✓' : '✗'} | ${v2 ? '✓' : '✗'} | ${v3 ? '✓' : '✗'} | ${cell([...unknownContact.map((u) => `unknown origin: ${u}`), ...notes].join('; '))} |`,
    ),
  ),
  '',
].join('\n')
const reportUrl = new URL(`resources-golden-${stamp}.md`, outDir)
await writeFile(reportUrl, report)
await writeFile(new URL(`resources-golden-${stamp}.json`, outDir), JSON.stringify({ rows, nonUs }, null, 2))

console.log(`V1–V3 ${pct(passed, all.length)} (${passed}/${all.length}) · unknown contacts ${unknownContacts} · steps over limit ${overLimit} · targets ${met ? 'MET' : 'NOT MET'}`)
console.log(`Report: ${reportUrl.pathname}`)
process.exitCode = met ? 0 : 1
