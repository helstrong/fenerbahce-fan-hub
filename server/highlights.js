// Finds the highlights video for a finished Fenerbahçe football match on
// YouTube, searching only an allowlist of official channels per competition.
//
// TheSportsDB has no highlights for the Süper Lig, Turkish Cup or UEFA games
// (it does for the EuroLeague — those come straight from the event's strVideo).
// The broadcasters do post them, in a consistent format, so this searches each
// competition's channel with the YouTube Data API and matches on team names.
//
// Shared by the Vite dev middleware and the production Express server, like
// news.js. Needs YOUTUBE_API_KEY; without one, the feature reports itself off
// and the match page simply has no video for these competitions.
//
// Quota: a search costs 100 units of YouTube's default 10,000/day, so searches
// are capped per day (YOUTUBE_DAILY_SEARCHES), only made for Fenerbahçe's own
// finished matches, and their results cached — a found video for good, a miss
// for a while depending on how recent the match is.

// Allowlisted channels per TheSportsDB league id. Channel ids, not names, so a
// lookalike channel can't slip in. Checked Dec 2026: each posts every match of
// its competition, titled with both team names.
//
// UEFA competitions have no channel yet. The one candidate found, CANAL+ Sport
// Austria, only covers some matches and limits its videos to Austria, which
// makes them unplayable for nearly everyone.
const CHANNELS = {
  // Süper Lig — beIN SPORTS Türkiye (the main channel, not "beIN SPORTS Arşiv",
  // which re-posts old seasons and would match the wrong year's fixture).
  // Its highlights are blocked in Turkey itself (domestic rights sit
  // elsewhere); they play everywhere else, and the page says so.
  4339: [{ id: 'UCPe9vNjHF1kEExT5kHwc7aw', name: 'beIN SPORTS Türkiye' }],
  // Turkish Cup — the competition's official channel; no country blocks.
  4960: [{ id: 'UCRiplhSB19YwGQ2unSHQJig', name: 'Ziraat Türkiye Kupası' }],
}

// A video only allowed in a handful of countries is as good as unavailable,
// so it's passed over rather than shown.
const MIN_ALLOWED_COUNTRIES = 10

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// Highlights go up within hours of full time; a week covers late uploads.
const SEARCH_WINDOW_MS = 7 * DAY
// Don't look before the match can have finished.
const EARLIEST_SEARCH_MS = 2 * HOUR

// ---- Title matching -------------------------------------------------------

// Lowercase, Turkish dotted/dotless i folded, accents stripped — so
// "Başakşehir", "Basaksehir" and "BAŞAKŞEHİR" all compare equal.
export function normalise(s) {
  return String(s ?? '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
}

// Words that say nothing about which club it is, and are often dropped or
// added between data sources ("İstanbul Başakşehir" vs "Başakşehir",
// "Erzurumspor" vs "Erzurumspor FK").
const GENERIC = new Set(['fk', 'sk', 'fc', 'as', 'ac', 'sc', 'cf', 'afc', 'istanbul', 'kulubu', 'club', 'spor', 'jk'])

function teamTokens(name) {
  return normalise(name)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !GENERIC.has(t))
}

const HIGHLIGHT_WORDS = /highlight|ozet|zusammenfassung/
// Highlights-sounding videos that aren't this match: "Son 5 Maçın Özeti" (the
// last five meetings, posted as a preview) and full-match replays.
const NOT_THIS_MATCH = /son \d+ mac|maclarin ozeti|tamami|full mac|full match/

/** True when a video title is a highlights video naming both clubs. */
export function titleMatches(title, home, away) {
  const t = normalise(title)
  if (!HIGHLIGHT_WORDS.test(t) || NOT_THIS_MATCH.test(t)) return false
  const named = (team) => teamTokens(team).some((token) => t.includes(token))
  return named(home) && named(away)
}

// ---- Config helpers --------------------------------------------------------

/**
 * Cleans an API key as pasted into an env var: surrounding whitespace and
 * quotes are dropped, since hosting dashboards (Coolify included) pass a
 * quoted value through literally and Google then rejects the key.
 */
export function cleanKey(raw) {
  const key = String(raw ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
  return key || undefined
}

/** One line for the startup log: whether highlights are on, never the key. */
export function describeKey(key) {
  if (!key) return 'YouTube highlights: off (no YOUTUBE_API_KEY)'
  const looksRight = /^AIza[\w-]{35}$/.test(key)
  return `YouTube highlights: on (key ${key.length} chars${looksRight ? '' : ', unexpected format — expected AIza… 39 chars'})`
}

// ---- Service ----------------------------------------------------------------

/**
 * @param {object} opts
 * @param {string} [opts.youtubeKey]        YouTube Data API key; none → feature off
 * @param {string} [opts.youtubeBase]       API base (overridable for tests)
 * @param {number} [opts.dailySearches]     cap on search calls per UTC day
 * @param {(eventId: string) => Promise<any>} opts.lookupEvent  raw TheSportsDB event, or null
 * @param {string[]} opts.teamIds           Fenerbahçe's TheSportsDB ids
 */
export function createHighlights({
  youtubeKey,
  youtubeBase = 'https://www.googleapis.com/youtube/v3',
  dailySearches = 80,
  lookupEvent,
  teamIds,
}) {
  const fener = new Set(teamIds.map(String))
  const cache = new Map() // eventId -> { result, until }
  const pending = new Map() // eventId -> Promise, so concurrent requests share one search
  let quota = { day: '', searches: 0 }

  const remember = (eventId, result, ttl) => {
    cache.set(eventId, { result, until: ttl === Infinity ? Infinity : Date.now() + ttl })
    if (cache.size > 5000) cache.delete(cache.keys().next().value)
    return result
  }

  // Reserves one search from today's allowance, or returns false when spent.
  function takeSearch() {
    const today = new Date().toISOString().slice(0, 10)
    if (quota.day !== today) quota = { day: today, searches: 0 }
    if (quota.searches >= dailySearches) return false
    quota.searches += 1
    return true
  }

  async function youtube(path, params) {
    const qs = new URLSearchParams({ ...params, key: youtubeKey })
    const res = await fetch(`${youtubeBase}/${path}?${qs}`)
    if (!res.ok) {
      // Google's reason ("API key not valid", "Requests from referer <empty>
      // are blocked", "quotaExceeded"…) is what makes a failure fixable, so
      // it goes into the error — with the key scrubbed, just in case.
      const body = await res.json().catch(() => null)
      const reason = body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? ''
      const message = String(body?.error?.message ?? '').split(youtubeKey).join('[key]')
      throw new Error(`YouTube ${path}: HTTP ${res.status} ${reason} — ${message}`.trim())
    }
    return res.json()
  }

  async function search(channel, ev, kickoff) {
    const data = await youtube('search', {
      part: 'snippet',
      channelId: channel.id,
      // Relevance, not date: a channel posts dozens of clips after a big match
      // (goals, shorts, vlogs), and sorting by date pushed the highlights
      // video off the first page. "highlights|özet" is an OR in YouTube's
      // query syntax, covering both title styles.
      q: `${ev.strHomeTeam} ${ev.strAwayTeam} highlights|özet`,
      type: 'video',
      order: 'relevance',
      maxResults: '25',
      publishedAfter: new Date(kickoff).toISOString(),
      publishedBefore: new Date(kickoff + SEARCH_WINDOW_MS).toISOString(),
    })
    // Earliest upload first: if the same clubs met twice inside the window
    // (cup and league a few days apart), the first video is this match's.
    return (data.items ?? [])
      .filter((it) => it.id?.videoId && titleMatches(decode(it.snippet?.title), ev.strHomeTeam, ev.strAwayTeam))
      .sort((a, b) => Date.parse(a.snippet.publishedAt) - Date.parse(b.snippet.publishedAt))
  }

  // 1 unit for all candidates: whether each can be embedded, and where it's
  // blocked or allowed, so the page can say so instead of showing a player
  // that won't play.
  async function videoStatuses(ids) {
    try {
      const data = await youtube('videos', { part: 'status,contentDetails', id: ids.join(',') })
      return new Map(
        (data.items ?? []).map((v) => {
          const r = v.contentDetails?.regionRestriction ?? {}
          return [
            v.id,
            {
              embeddable: v.status?.embeddable !== false,
              ...(Array.isArray(r.blocked) && r.blocked.length ? { blockedIn: r.blocked } : {}),
              ...(Array.isArray(r.allowed) ? { allowedIn: r.allowed } : {}),
            },
          ]
        }),
      )
    } catch {
      return new Map()
    }
  }

  async function find(eventId) {
    const ev = await lookupEvent(eventId)
    if (!ev) return remember(eventId, { video: null, reason: 'unknown-event' }, DAY)

    const ours = fener.has(String(ev.idHomeTeam)) || fener.has(String(ev.idAwayTeam))
    if (!ours) return remember(eventId, { video: null, reason: 'not-covered' }, Infinity)

    // The provider's own video (EuroLeague) needs no search at all.
    if (ev.strVideo) return remember(eventId, { video: { url: ev.strVideo, source: 'provider' } }, Infinity)

    const channels = CHANNELS[ev.idLeague]
    if (!channels) return remember(eventId, { video: null, reason: 'not-covered' }, Infinity)

    // No score yet (not played, postponed, or the provider is behind): a
    // search would only spend quota. Check back in a while.
    const scored = ev.intHomeScore != null && ev.intHomeScore !== '' && ev.intAwayScore != null && ev.intAwayScore !== ''
    if (!scored) return remember(eventId, { video: null, reason: 'not-finished' }, HOUR)

    const kickoff = Date.parse(
      String(ev.strTimestamp || `${ev.dateEvent}T${ev.strTime || '00:00:00'}`).replace(/(?<!Z|[+-]\d\d:?\d\d)$/, 'Z'),
    )
    const age = Date.now() - kickoff
    if (!Number.isFinite(kickoff) || age < EARLIEST_SEARCH_MS) {
      return remember(eventId, { video: null, reason: 'too-early' }, 30 * 60 * 1000)
    }

    for (const channel of channels) {
      if (!takeSearch()) return { video: null, reason: 'quota' } // not cached: try again tomorrow
      const hits = await search(channel, ev, kickoff)
      if (!hits.length) continue
      const statuses = await videoStatuses(hits.slice(0, 5).map((h) => h.id.videoId))
      for (const hit of hits.slice(0, 5)) {
        const id = hit.id.videoId
        const status = statuses.get(id) ?? { embeddable: true }
        if (status.allowedIn && status.allowedIn.length < MIN_ALLOWED_COUNTRIES) continue
        return remember(
          eventId,
          {
            video: {
              url: `https://www.youtube.com/watch?v=${id}`,
              title: decode(hit.snippet.title),
              channel: channel.name,
              source: 'youtube',
              ...status,
            },
          },
          Infinity,
        )
      }
    }

    // Nothing yet. A recent match may still get its upload, so look again
    // later; once the window has passed, it isn't coming.
    const retry = age < 3 * DAY ? 2 * HOUR : age < SEARCH_WINDOW_MS + DAY ? DAY : Infinity
    return remember(eventId, { video: null, reason: 'not-found' }, retry)
  }

  /** Resolves to { video: {...} | null, reason? }. Never rejects for "no video". */
  return async function highlights(eventId) {
    if (!youtubeKey) return { video: null, reason: 'disabled' }

    const hit = cache.get(eventId)
    if (hit && hit.until > Date.now()) return hit.result

    const inFlight = pending.get(eventId)
    if (inFlight) return inFlight

    const p = find(eventId).finally(() => pending.delete(eventId))
    pending.set(eventId, p)
    return p
  }
}

// The search API returns titles HTML-escaped ("Fenerbah&#231;e", "&amp;").
function decode(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
