# anuri — AI Agents Implementation Plan

**Goal:** Use LangGraph (built on LangChain) and Claude (Anthropic API) to run agents that (1) write wellness quotes and (2) find wellness resources near a given location that are real and can be checked.

**Status:** Revised 2026-11-12 for Netlify hosting (see §11). Phases 0–3 are built (see §10); this plan is updated as decisions change. Work happens on the `develop-JS` branch of `anuri-app`.
**Hosting principle:** Everything runs on **Netlify's free plan**: the React site, the agent functions, scheduled jobs and the cache. There is no separate server.
**Cost principle:** The only paid dependencies are the **Claude API** (model tokens and the server-side `web_search` tool) and the **LangChain ecosystem** (LangSmith has a free tier). Everything else is open source or on a free tier. See §2.1.
**Related:** [DESIGN_DOCUMENT.md](../../DESIGN_DOCUMENT.md) (brand, tone, page specs) · [anuri-app/](../) (React + Vite frontend, and from now on the agent functions too)

---

## 1. What exists today

| Area | Current state | What changes |
|---|---|---|
| `/resources` page | 3 hard-coded resources, location fixed to "Atlanta, GA" | Resources come from the **Resource Agent**, based on the user's location |
| `/daily` page | 1 hard-coded quote | Quote comes from the **Quote Agent**, tied to the day's theme |
| Homepage `QuoteBlock` | Static quote | Same Quote Agent output |
| `src/lib/api.ts` | Stub backend (`subscribeToWaitlist`) | Add `getDailyQuote()` and the resource job calls |
| Hosting | Static SPA on Netlify (`public/_redirects`) | Add **Netlify Functions** (TypeScript) in the same repo and deploy |
| `config.waitlistMode` | Hides app sections in v1 | Agents ship behind `config.agentsEnabled` and go live with v2 |

**Product rule the agents must follow** (from the design doc): *"Evidence-based… No miracle cures, no trends."* Tone is *"empowering, research-backed, direct, never preachy or toxic-positivity."* Every agent output is checked against this rule before it is shown.

---

## 2. Architecture

```
┌────────────────────────────── Netlify (free plan) ──────────────────────────────┐
│                                                                                 │
│  anuri-app (React SPA)                Netlify Functions (TypeScript)            │
│  - Geolocation API      ── /api/* ──▶  quote            GET  → cached quote     │
│  - lib/api.ts           ◀──────────    resources-start  POST → cached | job_id  │
│  - drives resource                     resources-step   POST → runs ONE step    │
│    jobs step by step                                                            │
│                                        Scheduled functions (≤ 30 s each)        │
│                                        daily-quote      generate today's quote  │
│                                        prewarm          advance launch-area jobs│
│                                                                                 │
│  Netlify Blobs: cache · job state (LangGraph checkpoints) · rate-limit counters │
└─────────────────────────────────────────┬───────────────────────────────────────┘
                                          │ outgoing HTTPS
          ┌───────────────────────────────┼─────────────────────────────────┐
          ▼                               ▼                                 ▼
  Claude API (Anthropic)          OpenStreetMap                      Source websites
  - models via LangChain          - Nominatim (geocoding)            (fetched + read with
  - server-side `web_search`                                          Readability for checks)

  GitHub Actions (weekly) ── Geofabrik state extract → osmium filter → agents/data/osm-places/*.json
```

### Why resource searches run in steps

Free-plan Netlify functions are cut off after about 10–30 s (sources disagree; Phase 0 confirms the real number). Background functions, which can run for 15 min, appear to need a paid plan. An uncached resource search takes 10–40 s, so it can't run in one request. Instead:

1. `resources-start` checks the cache. On a hit it returns the results straight away. On a miss it creates a **job**, saves the initial LangGraph state to Blobs and returns `{ job_id }`.
2. The browser calls `resources-step` in a loop. Each call loads the job's checkpoint, runs **one graph node** (the graph is compiled with `interruptAfter` on every node), saves the checkpoint and returns `{ status, progress }`. Each node is designed to finish within **~8 s**.
3. When the graph reaches END, the results go into the cache and the last step returns them.

The progress status from each step drives the monospace status line in the UI ("searching movement…", "verifying 7 places…").

Results for the **launch area** (§3.6) are generated ahead of time by the `prewarm` scheduled function, using the same step runner. Most users therefore get cached results and never wait.

### Stack choices

| Concern | Choice | Cost | Why |
|---|---|---|---|
| Language | **TypeScript** | Free | Netlify Functions support JS/TS and Go, not Python. TypeScript also matches the frontend. |
| Orchestration | **LangGraph.js (`@langchain/langgraph`)** | Free (MIT) | Loops (refine searches), parallel branches (`Send` per category), typed state, and **checkpointers + `interruptAfter`**, which make the step-by-step runner possible. |
| Checkpoint store | `JobCheckpointSaver` (`agents/checkpoint.ts`): LangGraph's `MemorySaver` plus a JSON export/import of the latest checkpoint, stored in the job record on **Netlify Blobs** | Free | Saves graph state between step calls, keyed by `job_id`. Built this way (2026-12-02) instead of a full custom `BaseCheckpointSaver`: the runner only ever resumes from the latest checkpoint, so one JSON snapshot per job is enough. |
| LLM | **Claude via `@langchain/anthropic` (`ChatAnthropic`)**, which wraps the official `@anthropic-ai/sdk` | Paid (allowed) | Tool calling and `withStructuredOutput` (zod schemas). Claude Sonnet 5.5 (`claude-sonnet-5-5`) for search, extraction and notes; Claude Opus 5.5 (`claude-opus-5-5`) for quote drafts. Both set via env vars. Thinking is adaptive and controlled with `effort` (`low` for steps that must be fast). Requests opt into server-side refusal fallbacks. |
| Web search | **Claude's server-side web search tool** (`web_search_20260209`, via `@anthropic-ai/sdk`) | Paid per search + tokens | Runs on Anthropic's servers inside one Messages request, so nothing extra to host. Returns `web_search_tool_result` blocks plus text with `web_search_result_location` citations (URL, title, cited text), which become `SearchHit`s. `max_uses` caps searches per request. Phase 0 also times the basic `web_search_20250305` variant in case it fits the step budget better. |
| Page content | **`fetch` + `@mozilla/readability` + `linkedom`** | Free (Apache-2.0 / ISC) | The V4 claim check needs the source page's own text, not the search tool's summary. |
| Geocoding | **OSM Nominatim** (`/search`, `/reverse`) | Free | Text or lat/lng → city, state, coordinates. Max 1 request/s, a real `User-Agent` with contact email, cache results. Launch-area cities and suburbs are pre-geocoded in a data file. |
| Place check | **Pre-downloaded OSM data**: a weekly GitHub Actions job downloads the **Geofabrik** extract for each launch area's state, filters it with **`osmium`** to the wellness tags in `osm-tags.ts`, and commits one JSON file per launch area (`agents/data/osm-places/{area}.json`) | Free | Name, `addr:*`, phone, website, opening hours, lifecycle and `check_date` tags, coordinates. Lookups are in-memory and take milliseconds. Live Overpass was dropped: in Phase 0 the public servers returned 502s or took 18 s+ for a tiny query. The commit triggers a normal Netlify deploy, so the data ships with the functions and works offline in local dev. |
| Fuzzy matching | **`fastest-levenshtein`** | Free (MIT) | Name similarity for V1a. |
| Distance / geohash | Haversine in plain TS · **`ngeohash`** | Free (MIT) | No API needed. |
| Validation | **zod** | Free (MIT) | Request validation and LLM structured-output schemas in one place. |
| Scheduled jobs | **Netlify scheduled functions** | Free | Daily quote and launch-area prewarm. 30 s limit per run. |
| Cache | **Netlify Blobs** | Free | Results only need refreshing about once a day. Replaces Supabase. |
| Rate limiting | Netlify's built-in function rate limiting if the free plan includes it; otherwise a per-IP counter in Blobs | Free | Caps Claude API spend from abuse. |
| Observability | **LangSmith** (free Developer plan) via `LANGSMITH_TRACING=true` | Free tier | Traces every node, tool call and token count; runs eval datasets (§7). Langfuse is the free fallback. |
| Tests / evals in CI | **Vitest** + **GitHub Actions** | Free | CI only, not hosting. |

### 2.1 Cost summary

| Item | Monthly cost |
|---|---|
| Claude API: tokens **and per-search `web_search` fees** | Pay per use. The only real running cost (see §8) |
| LangChain / LangGraph / LangSmith Developer | $0 |
| Readability, linkedom, zod, ngeohash, fastest-levenshtein, Vitest | $0 (open source) |
| Nominatim, Geofabrik extracts, osmium | $0 (public service / free downloads / open source) |
| Netlify free plan (site, functions, scheduled functions, Blobs), GitHub Actions | $0 within free limits |

Check Netlify's free-plan limits (function invocations, run time, Blobs storage) and Anthropic's current model and web search pricing before launch; both change.

---

## 3. Agent 1 — Resource Agent (location → verified resources)

### 3.1 Input / output

```ts
const ResourceRequest = z.object({
  location: z.string().optional(),          // "Atlanta, GA" (manual entry)
  lat: z.number().optional(),               // from browser Geolocation (rounded server-side)
  lng: z.number().optional(),
  categories: z.array(z.enum(["Movement", "Mind", "Nutrition"])).default(["Movement", "Mind", "Nutrition"]),
  radiusMiles: z.number().default(10),
  limitPerCategory: z.number().default(5),
});

const Resource = z.object({
  name: z.string(),
  kind: z.enum(["Movement", "Mind", "Nutrition"]),
  address: z.string(),
  lat: z.number(),
  lng: z.number(),
  distanceMiles: z.number(),                // calculated, never written by the LLM
  website: z.string().url().nullable(),
  phone: z.string().nullable(),
  note: z.string().max(60),                 // brand voice, e.g. "Free Sunday sits"
  tags: z.array(z.string()),                // e.g. ["women-owned", "beginner-friendly", "sliding-scale"]
  sources: z.array(z.string().url()),       // pages that support the note/tags
  osmRef: z.string().nullable(),            // e.g. "node/123456789"
  verifiedVia: z.enum(["osm", "website"]),  // which V1 path passed (see 3.4)
  verification: Verification,               // see 3.4
  verifiedAt: z.string().datetime(),
});
```

### 3.2 Graph

Every node runs as **one step call** (§2) and must finish within ~8 s.

**As built in Phase 3 (2026-12-02),** v1 is linear: `plan_search → search ⟲ (one category per step) → fetch_sources → extract ⟲ (one category per step) → verify ⟲ (batches of ≤ 8 candidates, ≤ 3 needing a geocode) → rank_and_write`. Differences from the diagram below:
- The location is resolved in `POST /api/resources`, **before** the job starts, so the cache can be checked first; the graph starts with the resolved place.
- Search queries are fixed per category (`prompts.ts`), not written by an LLM: one query per category fits the step budget, and a planning call added cost without better results.
- In launch areas, `plan_search` also seeds candidates from the OSM data (places with a website first).
- Websites for search candidates must appear in the retrieved material (search hits, page links or text); anything the model writes that isn't there is dropped. A domain given for several places (a directory or article) is dropped too.
- Notes are written only from a place's name, category, OSM tags and verified tags, never from page text.

```
          ┌──────────────────┐
 START ──▶│ resolve_location │  Nominatim (or launch-area table) → {city, state, lat, lng}; non-US → stop with a friendly message
          └────────┬─────────┘
                   ▼
          ┌──────────────────┐
          │  plan_queries    │  LLM: 2–3 search queries per category
          └────────┬─────────┘
                   ▼   fan-out with Send() — one branch per category
     ┌─────────────┼─────────────┐
     ▼             ▼             ▼
 ┌────────┐   ┌────────┐   ┌────────┐
 │ search │   │ search │   │ search │   Claude web_search (basic tool, 1 search) + OSM data lookup near (lat,lng)
 └───┬────┘   └───┬────┘   └───┬────┘   using the category → OSM tag map
     ▼            ▼            ▼
 ┌────────────────────────────────────┐
 │ fetch_sources                      │  fetch + Readability on cited pages (capped, parallel, 5 s each)
 └────────────────┬───────────────────┘
                  ▼
 ┌────────────────────────────────────┐
 │ extract_candidates                 │  LLM withStructuredOutput → Candidate[]
 │                                    │  Rule: only use facts found in retrieved text
 └────────────────┬───────────────────┘
                  ▼
 ┌────────────────────────────────────┐
 │ verify  (deterministic, no LLM)    │  see 3.4 — drops anything that fails
 └────────────────┬───────────────────┘
                  ▼
        ┌──────────────────┐   not enough verified AND attempts < 2
        │ enough_results?  │ ─────────────────────────────▶ refine_queries ──▶ (back to search)
        └────────┬─────────┘
                 ▼ yes / attempts exhausted
 ┌────────────────────────────────────┐
 │ rank_and_write                     │  dedupe by osmRef / website domain, sort by distance
 │                                    │  + relevance, LLM writes `note` in brand voice (sources only)
 └────────────────┬───────────────────┘
                  ▼
 ┌────────────────────────────────────┐
 │ safety_review                      │  rejects miracle-cure / unlicensed medical claims
 └────────────────┬───────────────────┘
                  ▼
                 END
```

Phase 0 measured one basic web search at 6.4 s, so each category's search runs as **its own step** (one category per call) rather than all three in one superstep.

The category → OSM tag rules live in `agents/data/osm-tags.ts` (tuned 2026-11-17 after the first Atlanta build: 2,635 places, 59% parks, few therapists):

| Category | OSM tags |
|---|---|
| Movement | `leisure=fitness_centre`, `leisure=sports_centre`, `sport=yoga`, `sport=pilates`. Parks removed: a park on its own isn't a resource; walking groups can still be found by web search and verified by website. |
| Mind | `healthcare=psychotherapist`, `healthcare=counselling`, `healthcare=psychologist`, `healthcare=doctor` **with** `healthcare:speciality=psychiatry`, `amenity=social_facility` **only** for support services (`social_facility:for` = mental_health / women / abused / victim / drug_addicted, or `social_facility` = outreach / ambulatory_care; assisted living, nursing and group homes excluded), `amenity=community_centre` |
| Nutrition | `healthcare=dietitian`, `healthcare=nutrition_counselling`, `shop=health_food`, `amenity=marketplace` (farmers markets), `shop=greengrocer` |

### 3.3 State

```ts
const ResourceState = Annotation.Root({
  request: Annotation<ResourceRequest>(),
  place: Annotation<ResolvedPlace>(),                         // city, state, lat, lng
  queries: Annotation<Record<string, string[]>>(),            // category -> queries
  rawResults: Annotation<SearchHit[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  osmPlaces: Annotation<OsmPlace[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  pages: Annotation<Record<string, string>>(),                // url -> extracted text
  candidates: Annotation<Candidate[]>(),
  verified: Annotation<Resource[]>(),
  rejected: Annotation<Rejection[]>(),                        // kept for evaluation/debugging
  attempts: Annotation<number>(),
  progress: Annotation<string>(),                             // status line shown in the UI
});
```

State is checkpointed to Blobs after every node, so keep it small: cap `pages` to the text actually needed for V4, and truncate long pages.

### 3.4 Verification rules (the "legitimate and verifiable" requirement)

A candidate is shown **only if every hard check passes**. These checks are plain code, not LLM judgments.

V1 has two paths, chosen by **where the user is**, not tried one after the other:

- **Inside a launch area** (today the **Atlanta metro**: Atlanta, Sandy Springs, Dunwoody, Roswell, Alpharetta, see §3.6): a place passes V1 through **path A (OSM)** when it's in the pre-downloaded data, **otherwise through path B (website)**. This applies to all categories (relaxed 2026-11-17, because OSM has few therapists and dietitians).
- **Everywhere else in the US**: there is no OSM data, so places pass V1 only through **path B (website)**.

The UI labels path B results "Verified via website".

In launch areas, the OSM data also seeds the candidate list directly (OSM places near the user in each category), so results don't depend on web search finding them. Web search there is used for the notes and tags (V4).

| # | Check | How | Hard / soft |
|---|---|---|---|
| V1a | **The place exists (OSM)** — launch areas | The pre-downloaded OSM data has a place whose `name` matches the candidate with similarity ≥ 0.85 and distance ≤ `radiusMiles` | Hard (one of V1a / V1b) |
| V1b | **The place exists (website)** — fallback in launch areas, only path elsewhere | No OSM match, but: the official website is reachable (V3), the fetched page contains the place name and a street address **verbatim**, and Nominatim geocodes that address to a point ≤ `radiusMiles` away | Hard (one of V1a / V1b) |
| V2 | **Not marked closed** | No OSM lifecycle prefix (`disused:*`, `abandoned:*`, `was:*`), `opening_hours` not `closed`; **and** either the website works (V3) or a source page dated in the last 12 months mentions the place | Hard |
| V3 | **Website works** | `fetch` HEAD/GET, following redirects, returns 2xx/3xx within 5 s. Domain matches the OSM `website` / `contact:website` tag, if OSM has one | Hard if a website is listed |
| V4 | **Claims are backed by sources** | Every tag/claim must appear in page text fetched by us (not the search tool's summary). **As built:** tags are *found* by wording patterns on the place's own website (`agents/data/resource-tags.ts`), each limited to the categories it fits, so the LLM never proposes a tag. An LLM entailment check is not needed for v1 | Hard: an unsupported tag is **removed**; the resource is kept |
| V5 | **No hallucinated contact details** | Address and phone come from OSM tags, from Nominatim, or from text found verbatim on the official website. Never from LLM output | Hard (enforced by the schema) |
| V6 | **Credential check for Mind/clinical resources** | Sources show a **US** license type (LCSW, LPC, LMFT, PsyD, PhD, etc.) or a directory listing (Psychology Today, state licensing board). Without it, label it "community", not "clinical" | Soft: decides the label |
| V7 | **Recently confirmed** | OSM `check_date` / `survey:date` within 2 years, or a source page dated in the last 12 months | Soft: affects ranking |

The full `verification` record is returned to the client so the UI can show a "Verified · Oct 1" label and source links.

### 3.5 Always-present safety resources

The **Mind** category always shows a fixed, hand-checked crisis entry: **988 Suicide & Crisis Lifeline** (US only at launch). It comes from `agents/data/crisis-resources.json`, **not from the agent**, so it can never be hallucinated or dropped.

### 3.6 Launch area: Atlanta metro

`agents/data/launch-areas.json` lists the launch areas. Each area has a Geofabrik extract and a list of **localities** (cities and suburbs), each with its own centre, typed-name aliases and coverage radius. The area's coverage is the union of its localities' circles. **Today there is one area, the Atlanta metro:**

| Locality | Coverage | Note |
|---|---|---|
| Atlanta | 25 mi | Covers the centres of all four suburbs below |
| Sandy Springs, Dunwoody, Roswell, Alpharetta | 10 mi each | Extends coverage north (north Alpharetta is ~27 mi from downtown), and "Roswell, GA" resolves to Roswell's own centre, not downtown Atlanta |

Plain "Roswell" isn't an alias (Roswell, NM is better known); it goes through Nominatim.

The area gets:

1. **OSM data**: the weekly `osm-data` GitHub Actions job downloads the state extract (e.g. `georgia-latest.osm.pbf`), keeps the wellness places inside the area's coverage, and commits `agents/data/osm-places/{area}.json`. It can also be run by hand (`workflow_dispatch`), and locally with `brew install osmium-tool`.
2. **Prewarmed results**: the `prewarm` scheduled function walks through each locality, advancing one job per run within its 30 s limit, and refreshes the cache about once a week.

Adding a suburb = one locality entry and a re-run of the job. Adding a new metro = one area entry, a re-run, and one import in `osm-places/index.ts`.

---

## 4. Agent 2 — Quote Agent (unattributed quotes + a hand-checked library of real quotes)

### 4.1 The attribution problem

Famous quotes are often attributed to the wrong person, and an LLM will confidently assign quotes to people who never said them. Real quotes are therefore never found or attributed by Claude. **Updated 2026-12-02:** anuri shows two kinds of quote: **unattributed quotes**, written by Claude (original or drawn from existing quotes) and shown with **no author**, not even anuri; and **real quotes from a hand-checked library** (§4.4), each checked by a person against its original source and shown with its real author. Claude never puts a name on a quote. Automatic checking of quotes (Wikiquote + `verify_attr`) stays in *Later*.

### 4.2 Graph

```
START ─▶ pick_theme ─┬─ library quote due ─▶ use_library ─▶ END        (no Claude call)
            │         └─▶ draft_quote ─▶ tone_review ─▶ END
            ▼                                    │
   today's theme                                 └─ fail → one rewrite, then fallback quote from a hand-written list
   today's theme from DailyPage activities
   (e.g. "rest", "morning light", "consistency")
```

- **`pick_theme`**: fixed rotation by date over the day's activities. All users see the same daily quote, so it is generated once per day by the `daily-quote` scheduled function and cached. No web search is needed, so this fits easily in 30 s.
- **`draft_original`**: stronger model. Vision, voice and examples come from **`agents/skills/daily-quote/SKILL.md`**, a plain-Markdown guide the anuri team edits; the code adds only fixed rules (≤ 40 words, no cure/detox/weight claims, no emoji or attribution); quotes may be original or drawn from existing quotes. The reviewer reads the same guide, so quotes are written and judged against one vision.
- **`tone_review`**: rubric based on the design doc. Rejects:
  - toxic positivity ("just think positive", "good vibes only")
  - medical or diet claims ("detox", "burn fat", "cure")
  - shame or hustle framing
  - more than 40 words
  - clichés found in `agents/data/quote-blocklist.json`

  Rule checks (length, blocklist, banned phrases, emoji, attributions, repeats) run first and cost nothing; only drafts that pass them get the LLM review. If the review itself fails, the draft is not published. Fallback quotes are cached for the day too, so an outage costs one attempt per day.

### 4.3 Output

```ts
const Quote = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unattributed"), text, theme, date }),   // shown with no author
  z.object({ kind: z.literal("attributed"), author: z.string(), source: z.string(), text, theme, date }),
]);  // date: yyyy-mm-dd; source: e.g. "Peace Is Every Step (1991)"
```

### 4.4 Quote library (hand-checked real quotes)

- **`agents/data/quote-library.json`**: one entry per quote: `id`, exact `text`, `author`, `source` (book, speech or interview, with year), `sourceUrl` (or null for print), one `theme`, `checkedBy`, `checkedOn`. The anuri team adds entries only after checking the words against the original source. Claude never adds or edits entries.
- **Scheduling** (`agents/graphs/quotes/library.ts`) is a fixed function of the date: each theme comes up once per rotation; on its turn it shows a library quote if one is due, otherwise Claude writes one. No library quote repeats within **90 days**. With few quotes per theme, most days are written by Claude; once a theme has ⌈90 / rotation length⌉ quotes, every one of its days is a library quote.
- **Checks:** Vitest validates every entry (schema, known theme, unique ids, tone rules). A bad edit that slips through is logged and the library is skipped, so `/api/quote` keeps working.
- **Display:** the Daily page shows `— author, source` for attributed quotes (Phase 6).

---

## 5. API contract

All functions live in the same Netlify site, under `/api/*` (set with each function's `config.path`).

```
GET  /api/quote?date=2026-11-12
     → 200 Quote                       (read from Blobs; if missing, generate once and cache)
     → 400 if date is not within one day of today (US Eastern), so nobody can trigger generation for arbitrary dates

POST /api/resources
     body: ResourceRequest
     → 200 { location, resources: Resource[], generatedAt, cached: true }
     → 202 { jobId, progress }         (cache miss: the client starts stepping)

POST /api/resources/jobs/{jobId}/step
     → 200 { status: "running", progress }
     → 200 { status: "done", location, resources, generatedAt }
     → 200 { status: "failed", error }

GET  /api/healthz
```

- **Cache key:** `resources:{geohash5}:{sorted categories}:{radius}mi:{limit}`, reused for **7 days** (built 2026-12-02; was a per-day key, which would re-run every area daily). Geohash precision 5 ≈ 5 km cells. Everyone in the same area shares results, which improves privacy and keeps traffic to Nominatim low.
- **Errors from `POST /api/resources`:** 400 `invalid_request`, 422 `not_us` / `not_found`, 503 `geocoding_unavailable`; each with a `message` in the brand voice.
- **Job safety:** a job only advances when stepped; abandoned jobs expire after 1 hour. Only one step per job runs at a time (lock key in Blobs). If another user starts a job for the same cache key, they join the existing job.
- **Rate limits:** per IP (e.g. 10 new jobs/hour, generous on steps). LangGraph `recursionLimit` and a maximum of 2 refine loops cap cost per job.
- **CORS:** not needed; the site and functions share one origin.

---

## 6. Frontend integration (`anuri-app`)

1. **`src/lib/api.ts`**: add typed `getDailyQuote()` and `findResources()`. `findResources()` calls `/api/resources` and, on a 202, loops on the step endpoint, reporting progress through a callback. The UI depends only on these signatures.
2. **`ResourcesPage.tsx`**
   - Ask for `navigator.geolocation` only after the user clicks "Use my location". Also add a manual city/ZIP input. Replace the hard-coded "Atlanta, GA" with the resolved location.
   - Loading state: skeleton cards plus the monospace status line from each step's `progress`.
   - Empty, error and "US only for now" states in brand voice.
   - Footer credit: "Map data © OpenStreetMap contributors" (required by the ODbL).
3. **`ResourceCard.tsx`**: add `website`, `address`, `tags`, `sources`, `verifiedAt`, `verifiedVia`. Remove the per-place `image` (OSM has no photos; scraping raises licensing issues) and use a category image from `/assets`. Add a "Verified · date" label that opens the source list.
4. **`DailyPage.tsx` / `HomePage` `QuoteBlock`**: fetch the daily quote; show the hard-coded quote if the request fails.
5. **Feature flag:** `config.agentsEnabled` (`VITE_AGENTS_ENABLED`). If off, or the API fails, the current static data still renders.

---

## 7. Evaluation & quality gates

Set up evaluation **before** tuning prompts.

| Dataset | Contents | Metrics | Target |
|---|---|---|---|
| `resources-golden` | 12 **US** locations: large city, mid-size, rural, ambiguous ("Portland"), plus one non-US input to check the rejection message | % passing V1–V3 (reported separately for the Atlanta metro and other cities, and V1a vs V1b share in the metro) · OSM coverage: share of known Atlanta-metro wellness places found in the data · % working URLs · hallucination rate · avg distance · **steps per job and slowest step** · web_search calls and cost per job | ≥ 95% pass V1–V3, **0** contact details not from OSM / Nominatim / verbatim site text, no step over 8 s |
| `quotes-tone` | 50 generated quotes | Pass rate on the tone rubric, judged by an LLM and spot-checked by a person | ≥ 90% |

Run these as LangSmith experiments from GitHub Actions on every PR that changes prompts or graph code. Unit tests (Vitest) mock the Claude API, Nominatim and page fetches, and use a small OSM data fixture, so they don't depend on the network or spend money.

---

## 8. Security, privacy & cost

- **Secrets** (`CLAUDE_API_KEY`, `LANGSMITH_API_KEY`) are Netlify environment variables scoped to functions, never `VITE_*` vars. Non-secret settings: `CLAUDE_MODEL_FAST`, `CLAUDE_MODEL_QUOTE`, `NOMINATIM_URL`, `OSM_CONTACT_EMAIL` (used in the `User-Agent`, as Nominatim requires).
- **Location privacy:** round lat/lng to 2 decimals (≈ 1 km) on arrival. Never log raw coordinates. Cache by geohash, not by user. State this in the privacy policy.
- **Prompt injection from web pages:** wrap search results and page text as quoted, untrusted data in prompts. Tools are read-only; the LLM never decides which URLs get fetched beyond the cited sources. Final contact data comes only from OSM, Nominatim or verbatim site text (V5).
- **Cost control:** The Claude API bills **both tokens and each web search**. Limits: 2–3 queries per category, at most 2 refine loops, aggressive caching, launch-area prewarming, per-IP job limits, and a monthly spend limit in the Claude Console. Measure real cost per uncached job in Phase 0 and in `resources-golden` before setting the limits.
- **Free-service etiquette:** follow the [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/) (≤ 1 req/s, valid `User-Agent`, cache results). Geofabrik extracts are downloaded once a week per state. Serverless instances can't share an in-memory throttle, so keep a "last request" timestamp in Blobs and lean on the cache and the pre-geocoded launch-area localities.
- **Legal:** OSM data is under the ODbL. Show "© OpenStreetMap contributors" wherever OSM data appears. Disclaimer on the Resources page: "anuri doesn't endorse providers; always confirm details directly."

---

## 9. Repository layout

Netlify deploys functions from the same repo as the site, so the agents live inside `anuri-app`.

```
anuri-app/
├── netlify.toml                  build settings, functions dir, scheduled function crons
├── .env.example                  adds VITE_AGENTS_ENABLED; server vars documented, not set
├── src/                          (existing React frontend)
├── netlify/functions/            thin HTTP / schedule wrappers only
│   ├── quote.mts                 GET  /api/quote
│   ├── resources.mts             POST /api/resources
│   ├── resources-step.mts        POST /api/resources/jobs/:jobId/step
│   ├── healthz.mts               GET  /api/healthz
│   ├── daily-quote.mts           scheduled: 05:00 UTC (today + tomorrow, US Eastern)
│   └── prewarm.mts               scheduled: e.g. every 15 min
├── agents/                       server-only code (own tsconfig, never imported by src/)
│   ├── config.ts                 env vars, model names
│   ├── schemas.ts                zod Request/Resource/Quote models
│   ├── cache.ts                  Netlify Blobs helpers
│   ├── jobs.ts                   step runner, locks, expiry
│   ├── checkpoint.ts             JobCheckpointSaver (latest checkpoint as JSON)
│   ├── tools/
│   │   ├── search.ts             Claude web_search → SearchHit[]
│   │   ├── fetch-page.ts         fetch + Readability
│   │   ├── geo.ts                distance, coordinate rounding, coverage check
│   │   ├── osm.ts                Nominatim (throttled) + OSM data lookup
│   │   └── url-check.ts
│   ├── skills/
│   │   ├── load-skill.ts         reads SKILL.md (frontmatter + Markdown; comments stripped)
│   │   └── daily-quote/SKILL.md  the quote guide, edited by the anuri team
│   ├── graphs/
│   │   ├── resources/            state.ts · nodes.ts · verify.ts · graph.ts · prompts.ts
│   │   └── quotes/               state.ts · nodes.ts · graph.ts · prompts.ts · checks.ts · models.ts
│   ├── data/
│   │   ├── crisis-resources.json
│   │   ├── launch-areas.json
│   │   ├── osm-places/           one JSON per launch area, written by the osm-data job
│   │   ├── osm-tags.ts
│   │   ├── fallback-quotes.json
│   │   ├── quote-blocklist.json
│   │   └── quote-themes.ts
│   ├── data-jobs/
│   │   └── build-osm-places.ts   osmium GeoJSON → osm-places/{city}.json
│   ├── evals/                    datasets + LangSmith eval runners
│   └── tests/                    Vitest unit tests with mocked tools
└── .github/workflows/
    ├── osm-data.yml              weekly: Geofabrik → osmium → commit osm-places/*.json
    └── evals.yml                 LangSmith evals on prompt/graph changes
```

---

## 10. Phased roadmap

| Phase | Deliverable | Done when |
|---|---|---|
| **0 — Setup & spike** ✅ (local) | `develop-JS` branch, `netlify.toml`, `agents/` tsconfig, dependencies, `/api/healthz`, latency spike. Results (2026-11-17, local): basic web search 6.4 s / 5 citations; newer web search 9.1 s / 0 citations; Nominatim 0.4–1.0 s; LangChain → Claude 0.9 s; Overpass unusable (502s, 18 s+). | Done locally. Still to do on a deploy preview: LangSmith trace, and the free-plan function time limit (free check: a function that just waits). |
| **1 — Tools** (1–2 days) ✅ 2026-11-17 (Atlanta metro data: 940 places) | `osm-data` workflow + `build-osm-places.ts`; `geo.ts`, `osm.ts`, `search.ts`, `fetch-page.ts`, `url-check.ts` with Vitest tests; `osm-tags.ts`; `launch-areas.json` | `atlanta-ga.json` built by the workflow; each tool returns typed results for "Atlanta, GA"; Nominatim throttle tested |
| **2 — Quote Agent** ✅ 2026-12-02 (`quotes-tone` 90%, 10 quotes) | Original path + tone review + fallback list; hand-checked quote library (§4.4); `daily-quote` scheduled function; `/api/quote` | `quotes-tone` ≥ 90%; quote cached per day |
| **3 — Step runner + Resource Agent v1** ✅ 2026-12-02 (`resources-golden`: 33/33 pass V1–V3, 0 unknown contacts, slowest step 7.6 s, ~$0.19 per uncached job, 38–48 s per job, locally) | `JobCheckpointSaver`, `jobs.ts`, start/step endpoints; linear graph: plan → search → fetch → extract → verify (V1–V5) → rank | A full job completes through step calls with no step over the limit; `resources-golden` ≥ 95% V1–V3 for Atlanta and 5 other US cities. **Open for Phase 4:** outside the launch area only 3–5 places per city pass (Atlanta: 15), mostly because search results give no website for the place or its site shows no street address; step times are still to be confirmed on a deploy preview. |
| **4 — Resource Agent v2** (2 days) | Parallel `Send()` per category, refine loop, V6/V7, 988 pinning, safety review; more results outside launch areas (e.g. a follow-up search for a place's own website when search results don't give one) | Full golden set meets §7 targets |
| **5 — Prewarm & hardening** (1–2 days) | `prewarm` scheduled function for the launch area, rate limits, job locks/expiry, error format | Launch-area localities served from cache; cached p95 < 300 ms on a deploy preview |
| **6 — Frontend** (2–3 days) | `api.ts`, geolocation + manual input, step loop with status line, new `ResourceCard` fields, loading/empty/error/US-only states, OSM credit, quote wiring, `agentsEnabled` flag | Resources and Daily pages run on live data in a deploy preview; static fallback when the flag is off |
| **7 — Launch prep** | Privacy policy update, disclaimers, eval CI gate, Claude Console spend limit, merge `develop-JS` → `main` | Turned on together with v2 (`VITE_WAITLIST_MODE=false`) |
| *Later* | **Automatically checked quotes** (Wikiquote + `verify_attr` + `quotes-attributed` precision eval ≥ 95%), beyond the hand-checked library; international locations; streamed progress; user-saved resources; "report a closed place" link; personalized quote themes; more categories (e.g. "Care": OB-GYN, pelvic-floor PT) | — |

---

## 11. Decisions

Decided 2026-11-12:

1. **OSM coverage:** ✅ OSM is good enough for launch. **Updated 2026-11-17:** OSM data is **pre-downloaded** (Geofabrik + osmium, weekly GitHub Actions job) instead of queried live through Overpass. First build (2,635 places) led to tuning the tag rules (no parks; social facilities only for support services; psychiatrists, psychologists and nutrition counselling added). In the launch area, a place is verified through OSM **or**, if it isn't there, through the website check (V1b), for all categories; elsewhere through the website check only. Keep `osm.ts` provider-independent.
2. **Search provider:** ✅ **Claude's server-side `web_search` tool**, the **basic `web_search_20250305` variant with 1 search per request** (Phase 0: 6.4 s with citations vs 9.1 s and no citations for `web_search_20260209`). Nothing to host; paid per search. SearXNG and DuckDuckGo are dropped.
3. **Geography at launch:** ✅ **US only.** 988 is the only crisis line; V6 uses US license types; non-US locations get a friendly "US only for now" message.
4. **Quote mix:** ✅ **Unattributed quotes plus a hand-checked library of real quotes** (updated 2026-12-02; was originals credited to anuri). Claude-written quotes carry no author and may draw on existing quotes. Real quotes are added by a person after checking the source; automatic checking stays in *Later*.
5. **Hosting:** ✅ **Netlify free plan, everything on Netlify.** The backend is TypeScript (LangGraph.js) in Netlify Functions; uncached resource searches run as a sequence of short steps; the launch area is generated ahead of time by a scheduled function. Work happens on the `develop-JS` branch.
6. **LLM provider:** ✅ **Claude** (decided 2026-11-17), replacing OpenAI. API key in `CLAUDE_API_KEY`.
7. **Launch area:** ✅ **Atlanta metro**: Atlanta, Sandy Springs, Dunwoody, Roswell and Alpharetta (decided 2026-11-17). More suburbs or metros = more entries in `launch-areas.json`.
8. **Step budget:** ✅ ~8 s per step holds locally with the basic web search (6.4 s). Each category's search runs as its **own step** for margin. Still to confirm on a deploy preview.

Still open:

9. **Free-plan function time limit**: confirm on a deploy preview with a free "wait" function.
