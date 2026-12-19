// Production server: serves the built SPA (dist/) and proxies /api/sportsdb to
// TheSportsDB, injecting the API key from a server-side env var. The key is
// never sent to the browser — clients only ever call this same-origin path.
// Also serves /api/news (see ./news.js) — filtered, cached club news.
//
// Env:
//   SPORTSDB_KEY       TheSportsDB API key (server-side secret; defaults to "123")
//   SPORTSDB_UPSTREAM  Upstream base (default https://www.thesportsdb.com)
//   PORT               Port to listen on (default 3000)
//   YOUTUBE_API_KEY    YouTube Data API key for football highlights (optional;
//                      without it the match centre only shows provider videos)
//   YOUTUBE_DAILY_SEARCHES  cap on YouTube searches per day (default 80)
//   TRUST_PROXY        Express "trust proxy" setting (default 1 — one reverse
//                      proxy in front, as with Coolify), so per-client rate
//                      limiting sees the real client address

import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanKey, createHighlights, describeKey } from './highlights.js'
import { fetchNews, newsSport } from './news.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(__dirname, '..', 'dist')

const KEY = (process.env.SPORTSDB_KEY || '123').trim()
const UPSTREAM = (process.env.SPORTSDB_UPSTREAM || 'https://www.thesportsdb.com').trim()
const PORT = Number(process.env.PORT || 3000)

// Only these v1 endpoints may be proxied — prevents the route being used as an
// open proxy to arbitrary paths — and each only with the parameters the app
// actually sends, in a validated format. Anything else is rejected, so extra
// or junk parameters can't be used to dodge the cache and spend the key.
const ID = /^\d{1,10}$/
const SEASON_PARAM = /^\d{4}(-\d{4})?$/
const ALLOWED = new Map([
  ['lookuptable.php', { l: ID, s: SEASON_PARAM }],
  ['eventslast.php', { id: ID }],
  ['eventsnext.php', { id: ID }],
  ['eventsseason.php', { id: ID, s: SEASON_PARAM }],
  ['lookup_all_players.php', { id: ID }],
  ['lookupteam.php', { id: ID }],
  ['lookupequipment.php', { id: ID }],
  // Player career history, loaded on demand when a squad row is expanded.
  ['lookuphonours.php', { id: ID }],
  ['lookupformerteams.php', { id: ID }],
  // TV listings for a single event, used to supplement the curated rights map.
  ['lookuptv.php', { id: ID }],
  // Match centre: one finished match, its timeline, team stats and lineups.
  ['lookupevent.php', { id: ID }],
  ['lookuptimeline.php', { id: ID }],
  ['lookupeventstats.php', { id: ID }],
  ['lookuplineup.php', { id: ID }],
])

/** The canonical query string for a request, or null if any parameter is unexpected or malformed. */
function canonicalQuery(spec, query) {
  const keys = Object.keys(query)
  if (keys.some((k) => !(k in spec))) return null
  const qs = new URLSearchParams()
  for (const [name, pattern] of Object.entries(spec)) {
    const value = query[name]
    if (value === undefined) continue
    if (typeof value !== 'string' || !pattern.test(value)) return null
    qs.set(name, value)
  }
  return qs.toString()
}

// Small in-memory cache: cuts upstream calls and blunts quota abuse. Bounded,
// and swept of expired entries, so it can't grow for the life of the process.
const CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX_ENTRIES = 2000
const cache = new Map()

function cacheSet(key, body) {
  cache.delete(key) // re-insert so Map order stays oldest-first
  cache.set(key, { at: Date.now(), body })
  while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value)
}

// Per-client cap on requests that reach the upstream (cache hits are free).
// Generous for real use — browsing seasons or a head-to-head costs a few dozen
// — but stops one client looping over ids to drain the key's quota.
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX_UPSTREAM = 120
const upstreamHits = new Map() // ip -> { start: number, count: number }

function overRateLimit(ip) {
  const now = Date.now()
  const entry = upstreamHits.get(ip)
  if (!entry || now - entry.start >= RATE_WINDOW_MS) {
    upstreamHits.set(ip, { start: now, count: 1 })
    return false
  }
  entry.count += 1
  return entry.count > RATE_MAX_UPSTREAM
}

setInterval(() => {
  const now = Date.now()
  for (const [key, hit] of cache) if (now - hit.at >= CACHE_TTL_MS) cache.delete(key)
  for (const [ip, entry] of upstreamHits) if (now - entry.start >= RATE_WINDOW_MS) upstreamHits.delete(ip)
}, 60 * 1000).unref()

const app = express()
app.disable('x-powered-by')
{
  const raw = (process.env.TRUST_PROXY ?? '1').trim()
  const n = Number(raw)
  app.set('trust proxy', raw === 'true' ? true : raw === 'false' ? false : Number.isInteger(n) ? n : raw)
}

// Keep the whole site out of search indexes (unofficial fan project). This
// header is authoritative and covers the SPA, assets, and API responses.
app.use((_req, res, next) => {
  res.set('X-Robots-Tag', 'noindex, nofollow')
  next()
})

app.get('/api/sportsdb/:endpoint', async (req, res) => {
  const { endpoint } = req.params
  const spec = ALLOWED.get(endpoint)
  if (!spec) return res.status(404).json({ error: 'unknown endpoint' })

  const qs = canonicalQuery(spec, req.query)
  if (qs === null) return res.status(400).json({ error: 'invalid parameters' })
  const cacheKey = `${endpoint}?${qs}`

  const hit = cache.get(cacheKey)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return res.json(hit.body)

  if (overRateLimit(req.ip)) {
    res.set('Retry-After', String(RATE_WINDOW_MS / 1000))
    return res.status(429).json({ error: 'too many requests' })
  }

  const url = `${UPSTREAM}/api/v1/json/${KEY}/${endpoint}${qs ? `?${qs}` : ''}`
  try {
    const upstream = await fetch(url)
    if (!upstream.ok) return res.status(upstream.status).json({ error: `upstream ${upstream.status}` })
    const body = await upstream.json()
    cacheSet(cacheKey, body)
    res.set('Cache-Control', 'public, max-age=600')
    res.json(body)
  } catch {
    res.status(502).json({ error: 'upstream request failed' })
  }
})

// Fenerbahçe's ids in both sports, for limiting highlight searches to our own
// matches. Mirrors src/data/sports.ts (football id overridable at build time).
const TEAM_IDS = [process.env.VITE_TEAM_ID || '133807', '136071']

async function lookupEvent(eventId) {
  const res = await fetch(`${UPSTREAM}/api/v1/json/${KEY}/lookupevent.php?id=${encodeURIComponent(eventId)}`)
  if (!res.ok) throw new Error(`lookupevent: HTTP ${res.status}`)
  return (await res.json())?.events?.[0] ?? null
}

const YOUTUBE_KEY = cleanKey(process.env.YOUTUBE_API_KEY)

const highlights = createHighlights({
  youtubeKey: YOUTUBE_KEY,
  // Only for pointing tests at a stand-in API.
  youtubeBase: process.env.YOUTUBE_API_BASE?.trim() || undefined,
  dailySearches: Number(process.env.YOUTUBE_DAILY_SEARCHES) || 80,
  lookupEvent,
  teamIds: TEAM_IDS,
})

app.get('/api/highlights/:eventId', async (req, res) => {
  const { eventId } = req.params
  if (!ID.test(eventId)) return res.status(400).json({ error: 'invalid event id' })
  try {
    res.set('Cache-Control', 'public, max-age=600')
    res.json(await highlights(eventId))
  } catch (e) {
    // Logged so a broken key or quota problem shows up in the host's logs.
    console.error(`highlights ${eventId}: ${e?.message ?? e}`)
    res.status(502).json({ error: 'highlights lookup failed' })
  }
})

app.get('/api/news', async (req, res) => {
  try {
    const items = await fetchNews(newsSport(req.query.sport))
    res.set('Cache-Control', 'public, max-age=600')
    res.json({ items })
  } catch {
    res.status(502).json({ error: 'news feed request failed' })
  }
})

// The bundled assets are content-hashed, so caching them for an hour is safe.
// These four are not: they keep stable names across deploys, so a long max-age
// would pin whatever shipped last. That matters most for the service worker —
// it is the only channel for replacing itself, so if a bad one ever goes out,
// a cached copy would keep serving the broken app until it expired.
const NEVER_CACHE = new Set(['/sw.js', '/registerSW.js', '/manifest.webmanifest', '/index.html'])
app.use((req, res, next) => {
  if (NEVER_CACHE.has(req.path)) res.set('Cache-Control', 'no-cache')
  next()
})

// Static assets, then SPA fallback for client-side routes.
app.use(express.static(dist, { index: false, maxAge: '1h' }))
app.get('*', (_req, res) => {
  res.set('Cache-Control', 'no-cache')
  res.sendFile(path.join(dist, 'index.html'))
})

app.listen(PORT, () => {
  console.log(`fenerbahce-fan-hub listening on :${PORT} (key ${KEY === '123' ? 'FREE 123' : 'set'})`)
  console.log(describeKey(YOUTUBE_KEY))
})
