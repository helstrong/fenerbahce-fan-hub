import { CACHE_TTL_MS, IS_FREE_KEY, SEASON, USE_LIVE } from './config'
import { SPORT_LIST, isFener } from './sports'
import type { Sport, SportConfig } from './sports'
import {
  fetchClub,
  fetchCompetitionEvents,
  fetchCompetitionTables,
  fetchFixtures,
  fetchHeadToHead,
  fetchKits,
  fetchMatchDetail,
  fetchPlayerCareer,
  fetchPlayers,
  fetchSeasonFixtures,
  fetchStandings,
  fetchTvListings,
  roundRef,
} from './theSportsDb'
import type { CompetitionStandings, KnockoutStage, RoundRef } from './theSportsDb'
import { fetchNews } from './news'
import { rightsFor } from './broadcasts'
import {
  club as sampleClub,
  fixtures as sampleFixtures,
  kits as sampleKits,
  news as sampleNews,
  players as samplePlayers,
  standings as sampleStandings,
} from './seed'
import type { AppData, Broadcast, Fixture, Highlight, MatchDetail, PlayerCareer } from './types'

export type { CompetitionStandings, KnockoutStage, RoundRef }
export { roundRef, fetchHeadToHead }

// The single entry point every screen reads from. Swap the data source by
// toggling VITE_USE_SAMPLE in .env — the return shape (AppData) never changes.

export { IS_FREE_KEY, isFener }

// Season-scoped on purpose: the cached payload holds standings for whichever
// season was current when it was written, but nothing in it records that. When
// the season rolls over (SEASON is derived from the date, so this happens on
// its own every July) an entry written under the old season would otherwise be
// served as if it were current — the hero stats and form card would show the
// previous campaign's final table while the season-scoped Table card, which
// doesn't read this cache, correctly showed the new one. Keying by season makes
// the rollover self-healing instead of a stale-until-TTL bug.
// v6: cached fixtures written before the UTC fix carry kick-off times that
// would still render in the wrong zone, so the old entries have to be retired
// rather than waited out.
// v7: shirt numbers became strings (so "0" and "00" survive), and live games
// stopped being stored as finished — old entries would show both wrongly.
// Also keyed by sport, so football and basketball each keep their own copy and
// flipping the sport switch back and forth doesn't refetch either one.
const cacheKey = (sport: Sport) => `fener-fan-hub:data:v7:${sport}:${SEASON}`

// The bundled sample set is football only. Basketball in sample mode — or
// when the live fetch fails outright — shows empty sections with a warning
// rather than football data under the basketball switch.
function emptyData(warnings: string[]): AppData {
  return { standings: [], results: [], upcoming: [], players: [], kits: [], news: [], live: false, warnings }
}

const NO_BASKETBALL_SAMPLE = 'Sample data covers football only — basketball needs the live data source.'

function sampleData(cfg: SportConfig): AppData {
  if (cfg.sport !== 'football') return emptyData([NO_BASKETBALL_SAMPLE])

  const byDateAsc = (a: Fixture, b: Fixture) => +new Date(a.date) - +new Date(b.date)
  const finished = [...sampleFixtures].filter((f) => f.status === 'finished').sort(byDateAsc)
  const upcoming = [...sampleFixtures].filter((f) => f.status !== 'finished').sort(byDateAsc)
  return {
    club: sampleClub,
    standings: sampleStandings,
    results: finished.reverse(),
    upcoming,
    players: samplePlayers,
    kits: sampleKits,
    news: sampleNews,
    live: false,
    warnings: [],
  }
}

// Guards against a stale cache crashing the app: if a future change to AppData's
// shape ships without bumping CACHE_KEY, an old cached object would be missing a
// field the new UI expects (e.g. reading .length on undefined) with nothing to
// catch it. Checking the arrays actually exist costs little and means a stale
// shape falls back to a fresh fetch instead of a blank page.
function isValidCache(v: unknown): v is AppData {
  if (!v || typeof v !== 'object') return false
  const d = v as Partial<AppData>
  return (
    Array.isArray(d.standings) &&
    Array.isArray(d.results) &&
    Array.isArray(d.upcoming) &&
    Array.isArray(d.players) &&
    Array.isArray(d.kits) &&
    Array.isArray(d.news)
  )
}

function readCache(sport: Sport): AppData | null {
  try {
    const raw = localStorage.getItem(cacheKey(sport))
    if (!raw) return null
    const { t, v } = JSON.parse(raw)
    if (Date.now() - t > CACHE_TTL_MS) return null
    return isValidCache(v) ? v : null
  } catch {
    return null
  }
}

function writeCache(sport: Sport, data: AppData) {
  try {
    // The key now varies by season, so previous seasons' entries (and older
    // schema versions) would linger indefinitely. Drop them as we write —
    // keeping every sport's current entry, not just the one being written.
    const current = new Set(SPORT_LIST.map(cacheKey))
    for (const key of Object.keys(localStorage))
      if (key.startsWith('fener-fan-hub:data:') && !current.has(key)) localStorage.removeItem(key)

    localStorage.setItem(cacheKey(sport), JSON.stringify({ t: Date.now(), v: data }))
  } catch {
    /* ignore quota / private-mode errors */
  }
}

export async function loadAll(cfg: SportConfig, force = false): Promise<AppData> {
  if (!USE_LIVE) return sampleData(cfg)

  if (!force) {
    const cached = readCache(cfg.sport)
    if (cached) return cached
  }

  const [club, standings, fixtures, players, kits, news] = await Promise.allSettled([
    fetchClub(cfg),
    fetchStandings(cfg),
    fetchFixtures(cfg),
    fetchPlayers(cfg),
    fetchKits(cfg),
    fetchNews(cfg.sport),
  ])

  const warnings: string[] = []
  if (standings.status === 'rejected')
    warnings.push(`Standings unavailable — ${String(standings.reason?.message ?? standings.reason)}`)
  if (fixtures.status === 'rejected')
    warnings.push(`Fixtures unavailable — ${String(fixtures.reason?.message ?? fixtures.reason)}`)
  if (players.status === 'rejected')
    warnings.push(`Squad unavailable — ${String(players.reason?.message ?? players.reason)}`)
  if (news.status === 'rejected')
    warnings.push(`News unavailable — ${String(news.reason?.message ?? news.reason)}`)

  const data: AppData = {
    club: club.status === 'fulfilled' ? club.value : undefined,
    standings: standings.status === 'fulfilled' ? standings.value : [],
    results: fixtures.status === 'fulfilled' ? fixtures.value.results : [],
    upcoming: fixtures.status === 'fulfilled' ? fixtures.value.upcoming : [],
    players: players.status === 'fulfilled' ? players.value : [],
    kits: kits.status === 'fulfilled' ? kits.value : [],
    news: news.status === 'fulfilled' ? news.value : [],
    live: true,
    warnings,
  }

  // If nothing at all came back (provider down / rate-limited), fall back to the
  // bundled sample data so the app is never blank — but keep the warnings.
  if (!data.club && !data.standings.length && !data.results.length && !data.upcoming.length && !data.players.length) {
    if (cfg.sport !== 'football') return emptyData([...warnings, 'Live data unavailable.'])
    return { ...sampleData(cfg), warnings: [...warnings, 'Live data unavailable — showing sample data.'] }
  }

  // Only a complete load is cached. A partial one (some fetch rejected) would
  // otherwise replay its gaps and warnings on every page load for the whole
  // TTL, even after the upstream recovered; not caching it means the next
  // load simply tries again.
  if (!warnings.length) writeCache(cfg.sport, data)
  return data
}

// ---- season-scoped data (for the Table + Fixtures season selector) ------
// Independent of the once-loaded AppData: the Home dashboard stays on current
// rolling fixtures while these pages browse any season on demand.
export interface SeasonData {
  competitions: CompetitionStandings[]
  results: Fixture[]
  upcoming: Fixture[]
  warnings: string[]
}

export async function loadSeason(cfg: SportConfig, season: string): Promise<SeasonData> {
  if (!USE_LIVE) {
    if (cfg.sport !== 'football') return { competitions: [], results: [], upcoming: [], warnings: [NO_BASKETBALL_SAMPLE] }
    const s = sampleData(cfg)
    return {
      competitions: [
        {
          competitionId: cfg.leagueId,
          competitionName: 'Süper Lig',
          source: 'official',
          topZone: cfg.competitions[0].topZone,
          standings: s.standings,
          knockout: [],
          // Sample mode only carries Fenerbahçe's own fixtures, which is enough
          // for the expandable rows to show something real rather than nothing.
          events: [...s.results, ...s.upcoming],
        },
      ],
      results: s.results,
      upcoming: s.upcoming,
      warnings: [],
    }
  }

  // Fetched once and shared: both the fixtures merge and the competition
  // tables (which compute standings from full results) read from this.
  const { byId: events, failed } = await fetchCompetitionEvents(cfg, season)

  const [competitions, fixtures] = await Promise.allSettled([
    fetchCompetitionTables(cfg, season, events),
    fetchSeasonFixtures(cfg, season, events),
  ])

  const warnings: string[] = []
  // A competition whose season couldn't be fetched is missing from both the
  // tables and the fixtures — say so instead of letting it look unplayed.
  if (failed.length) warnings.push(`Season data unavailable for ${failed.join(', ')}`)
  if (competitions.status === 'rejected')
    warnings.push(`Standings unavailable — ${String(competitions.reason?.message ?? competitions.reason)}`)
  if (fixtures.status === 'rejected')
    warnings.push(`Fixtures unavailable — ${String(fixtures.reason?.message ?? fixtures.reason)}`)

  return {
    competitions: competitions.status === 'fulfilled' ? competitions.value : [],
    results: fixtures.status === 'fulfilled' ? fixtures.value.results : [],
    upcoming: fixtures.status === 'fulfilled' ? fixtures.value.upcoming : [],
    warnings,
  }
}

// ---- player career (on demand) ------------------------------------------
// Loaded only when a squad row is expanded, and memoised for the session so
// collapsing and reopening the same player doesn't refetch.
const careerCache = new Map<string, Promise<PlayerCareer>>()

export function loadPlayerCareer(cfg: SportConfig, playerId: string): Promise<PlayerCareer> {
  if (!USE_LIVE) return Promise.resolve({ spells: [], honours: [] })

  const hit = careerCache.get(playerId)
  if (hit) return hit

  const pending = fetchPlayerCareer(cfg, playerId).catch((e) => {
    // Don't cache a failure — a later expand should be able to retry.
    careerCache.delete(playerId)
    throw e
  })
  careerCache.set(playerId, pending)
  return pending
}

// ---- match centre (on demand) -------------------------------------------
// Loaded when a finished match is opened, and memoised for the session — a
// finished match doesn't change, so reopening it shouldn't refetch. A failure
// isn't memoised, so opening the match again retries.
const matchCache = new Map<string, Promise<MatchDetail>>()

const NO_DETAIL: Omit<MatchDetail, 'fixture'> = { events: [], stats: [], lineups: { home: [], away: [] } }

export function loadMatch(eventId: string): Promise<MatchDetail> {
  if (!USE_LIVE) {
    // Sample mode has the fixtures but none of the per-match detail.
    return Promise.resolve({ ...NO_DETAIL, fixture: sampleFixtures.find((f) => f.id === eventId) })
  }

  const hit = matchCache.get(eventId)
  if (hit) return hit

  const pending = fetchMatchDetail(eventId).catch((e) => {
    matchCache.delete(eventId)
    throw e
  })
  matchCache.set(eventId, pending)
  return pending
}

// Highlights for a match the data source has no video for, found server-side
// on the competition's official YouTube channel. Resolves to null when there
// isn't one (yet) — including when the server has no YouTube key — and never
// rejects: a missing video just means no Highlights section.
const highlightCache = new Map<string, Promise<Highlight | null>>()

export function loadHighlights(eventId: string): Promise<Highlight | null> {
  if (!USE_LIVE) return Promise.resolve(null)
  const hit = highlightCache.get(eventId)
  if (hit) return hit

  const pending = fetch(`/api/highlights/${encodeURIComponent(eventId)}`)
    .then((res) => (res.ok ? res.json() : null))
    .then((body) => (body?.video?.url ? (body.video as Highlight) : null))
    .catch(() => null)
    .then((video) => {
      // Only a found video is kept for the session; a miss is re-asked next
      // time, since the server knows when it's worth searching again.
      if (!video) highlightCache.delete(eventId)
      return video
    })
  highlightCache.set(eventId, pending)
  return pending
}

// ---- broadcasts (on demand) ---------------------------------------------
// Curated rights first, since they're the ones that are actually populated and
// name the home broadcaster; whatever live listings exist are appended as extra
// countries. Deduped on channel name so a curated entry and a matching listing
// don't both appear. Memoised per event for the session.
const broadcastCache = new Map<string, Promise<Broadcast[]>>()

export function loadBroadcasts(sport: Sport, eventId: string, competition: string): Promise<Broadcast[]> {
  const curated = rightsFor(sport, competition)
  if (!USE_LIVE) return Promise.resolve(curated)

  const hit = broadcastCache.get(eventId)
  if (hit) return hit

  const pending = fetchTvListings(eventId)
    // A missing or failed listing must not lose the curated rights, which are
    // the part most likely to be useful.
    .catch(() => [] as Broadcast[])
    .then((listings) => {
      const seen = new Set(curated.map((b) => b.channel.toLowerCase()))
      const extra = listings.filter((b) => !seen.has(b.channel.toLowerCase()))
      return [...curated, ...extra]
    })

  broadcastCache.set(eventId, pending)
  return pending
}

// ---- pure selectors -----------------------------------------------------
export const lastResult = (d: AppData): Fixture | undefined => d.results[0]
export const nextMatch = (d: AppData): Fixture | undefined => d.upcoming[0]
export const fenerStanding = (d: AppData) => d.standings.find((s) => isFener(s.team.id))
