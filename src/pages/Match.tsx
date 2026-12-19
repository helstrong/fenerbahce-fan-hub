import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { SectionTitle } from '../components/Card'
import Stripes from '../components/Stripes'
import TeamBadge from '../components/TeamBadge'
import { isFener, loadHighlights, loadMatch } from '../data/api'
import { useSport } from '../data/SportContext'
import type { Fixture, Highlight, LineupPlayer, MatchDetail, MatchEvent, MatchStat, Team } from '../data/types'
import { useI18n } from '../i18n/I18nContext'
import type { TranslationKey } from '../i18n/strings'
import { fmtMatchTime } from '../lib/format'
import { useRoundLabel } from '../lib/useRoundLabel'
import { isPlaceholderThumb, youTubeEmbedUrl, youTubeId, youTubeThumbUrl } from '../lib/youtube'

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; detail: MatchDetail }

// One finished match: score header, highlights, key moments, team stats and
// line-ups. Every section after the header only appears when the data source
// has it, since coverage varies by competition (see MatchDetail).
export default function Match() {
  const { t, locale } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const { eventId = '' } = useParams()
  const label = useRoundLabel()

  // The card that linked here already had the fixture, so the header can show
  // straight away; a direct visit waits for the lookup.
  const passed = (location.state as { fixture?: Fixture } | null)?.fixture
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    loadMatch(eventId)
      .then((detail) => !cancelled && setState({ status: 'ready', detail }))
      .catch(() => !cancelled && setState({ status: 'error' }))
    return () => {
      cancelled = true
    }
  }, [eventId])

  const detail = state.status === 'ready' ? state.detail : undefined
  const fixture = detail?.fixture ?? passed
  // Arrived from inside the app → go back to wherever that was (Fixtures, a
  // head-to-head, Home). A shared link has nothing to go back to.
  const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate('/fixtures'))

  const header = fixture && (
    <section className="relative -mx-4 mb-5 overflow-hidden border-b-2 border-fener-yellow bg-gradient-to-br from-fener-navy-glow via-fener-navy to-fener-navy-dark px-5 py-6 md:mx-0 md:rounded-2xl md:border-b-0 md:border-l-2">
      <Stripes />
      <div className="relative">
        <p className="text-center text-[10px] font-medium uppercase tracking-[0.08em] text-fener-yellow">
          {[fixture.competition, label(fixture)].filter(Boolean).join(' · ')}
        </p>
        <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <HeaderTeam team={fixture.home} />
          <div className="font-display text-[44px] font-bold leading-none">
            {fixture.homeScore != null && fixture.awayScore != null ? (
              <>
                {fixture.homeScore}
                <span className="px-1 text-white/30">–</span>
                {fixture.awayScore}
              </>
            ) : (
              <span className="text-white/35">vs</span>
            )}
          </div>
          <HeaderTeam team={fixture.away} />
        </div>
        <p className="mt-4 text-center text-[11px] text-white/50">
          {[fmtMatchTime(fixture.date, locale), fixture.venue].filter(Boolean).join(' · ')}
        </p>
      </div>
    </section>
  )

  return (
    <div>
      <button onClick={goBack} className="mb-3 inline-block text-[11px] font-semibold text-fener-yellow hover:underline">
        ← {t('common.back')}
      </button>

      {header}

      {state.status === 'loading' ? (
        <p className="text-sm text-white/40">{t('match.loading')}</p>
      ) : state.status === 'error' ? (
        <p className="text-sm text-result-loss">{t('match.error')}</p>
      ) : !fixture ? (
        <p className="text-sm text-white/40">
          {t('match.notFound')}{' '}
          <Link to="/fixtures" className="font-semibold text-fener-yellow hover:underline">
            {t('fixtures.title')}
          </Link>
        </p>
      ) : fixture.status !== 'finished' ? (
        <p className="text-sm text-white/40">{t('match.notPlayed')}</p>
      ) : (
        <MatchBody fixture={fixture} detail={state.detail} />
      )}
    </div>
  )
}

function MatchBody({ fixture, detail }: { fixture: Fixture; detail: MatchDetail }) {
  const { t } = useI18n()
  const { sport } = useSport()
  const { events, stats, lineups } = detail
  const hasLineups = lineups.home.length > 0 || lineups.away.length > 0

  // The provider's own video when it has one (EuroLeague); otherwise ask the
  // server, which searches the competition's official YouTube channel.
  const [found, setFound] = useState<{ id: string; video: Highlight | null } | null>(null)
  useEffect(() => {
    if (fixture.video) return
    let cancelled = false
    loadHighlights(fixture.id).then((video) => !cancelled && setFound({ id: fixture.id, video }))
    return () => {
      cancelled = true
    }
  }, [fixture.id, fixture.video])

  const video: Highlight | null | undefined = fixture.video
    ? { url: fixture.video }
    : found?.id === fixture.id
      ? found.video
      : undefined // still looking
  const nothing = video === null && !events.length && !stats.length && !hasLineups

  return (
    <div className="space-y-6">
      {video && (
        <section>
          <SectionTitle>{t('match.highlights')}</SectionTitle>
          <Highlights video={video} />
        </section>
      )}

      {events.length > 0 && (
        <section>
          <SectionTitle>{t('match.timeline')}</SectionTitle>
          <Timeline events={events} />
        </section>
      )}

      {stats.length > 0 && (
        <section>
          <SectionTitle>{t('match.stats')}</SectionTitle>
          <Stats stats={stats} fixture={fixture} />
        </section>
      )}

      {hasLineups && (
        <section>
          <SectionTitle>{t('match.lineups')}</SectionTitle>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <Lineup team={fixture.home} players={lineups.home} />
            <Lineup team={fixture.away} players={lineups.away} />
          </div>
        </section>
      )}

      {nothing && <p className="text-sm text-white/40">{t('match.noDetail')}</p>}

      <p className="text-[11px] leading-relaxed text-white/35">{t(sport === 'basketball' ? 'match.coverageBasketball' : 'match.coverage')}</p>
    </div>
  )
}

function HeaderTeam({ team }: { team: Team }) {
  const fener = isFener(team.id)
  return (
    <div className="flex min-w-0 flex-col items-center gap-2 text-center">
      <TeamBadge team={team} size={48} highlight={fener} />
      <span className={`line-clamp-2 text-sm leading-tight ${fener ? 'font-semibold text-white' : 'text-white/80'}`}>
        {team.name}
      </span>
    </div>
  )
}

// ---- Highlights ------------------------------------------------------------
// A click-to-play poster rather than an iframe on load: nothing is requested
// from YouTube (no player, no cookies) until the viewer asks for the video.
function Highlights({ video }: { video: Highlight }) {
  const { t } = useI18n()
  const { url } = video
  // Not embeddable → no player that would only show YouTube's error; link out.
  const id = video.embeddable === false ? null : youTubeId(url)
  const [playing, setPlaying] = useState(false)
  const [thumb, setThumb] = useState<'maxresdefault' | 'hqdefault'>('maxresdefault')
  const fallBack = () => setThumb('hqdefault')

  const link = (
    <a href={url} target="_blank" rel="noopener noreferrer" className="font-semibold text-fener-yellow hover:underline">
      {t('match.watchOnYouTube')}
    </a>
  )

  if (!id)
    return (
      <div className="rounded-2xl border border-white/10 bg-fener-navy px-4 py-3.5 text-sm">
        {video.title && <p className="mb-1 text-white/85">{video.title}</p>}
        {video.embeddable === false && <p className="mb-2 text-[11px] text-white/45">{t('match.noEmbed')}</p>}
        {link}
      </div>
    )

  return (
    <div>
      <div className="relative aspect-video overflow-hidden rounded-2xl border border-white/10 bg-black">
        {playing ? (
          <iframe
            src={youTubeEmbedUrl(id)}
            title={t('match.highlights')}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="absolute inset-0 h-full w-full"
          />
        ) : (
          <button
            onClick={() => setPlaying(true)}
            aria-label={t('match.playHighlights')}
            className="group absolute inset-0 h-full w-full"
          >
            <img
              src={youTubeThumbUrl(id, thumb)}
              alt=""
              loading="lazy"
              decoding="async"
              onLoad={(e) => thumb === 'maxresdefault' && isPlaceholderThumb(e.currentTarget) && fallBack()}
              onError={() => thumb === 'maxresdefault' && fallBack()}
              className="h-full w-full object-cover"
            />
            {/* A light vignette instead of dimming the whole image, so the
                picture stays crisp and the play button still stands out. */}
            <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-transparent transition group-hover:from-black/50" />
            <span className="absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-fener-yellow text-fener-navy shadow-lg transition group-hover:scale-105">
              <svg viewBox="0 0 24 24" className="ml-1 h-7 w-7" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
          </button>
        )}
      </div>
      <p className="mt-2 flex flex-wrap justify-between gap-2 text-[11px] text-white/40">
        <span>
          {video.channel && <>{t('match.via', { channel: video.channel })} · </>}
          {t('match.videoConsent')}
        </span>
        {link}
      </p>
      <RegionNote video={video} />
    </div>
  )
}

// Where the broadcaster blocks (or only allows) the video, named in the
// viewer's language — beIN's Süper Lig highlights, for one, don't play in
// Turkey. The server can't know the viewer's country, so this says where
// rather than guessing whether it applies.
function RegionNote({ video }: { video: Highlight }) {
  const { t, locale } = useI18n()
  const list = video.blockedIn?.length ? video.blockedIn : video.allowedIn
  if (!list?.length) return null
  let names: string[]
  try {
    const display = new Intl.DisplayNames([locale], { type: 'region' })
    names = list.map((code) => display.of(code) ?? code)
  } catch {
    names = list
  }
  // Long lists (some uploads block dozens of countries) are cut short.
  const shown = names.length > 6 ? [...names.slice(0, 6), '…'] : names
  const key = video.blockedIn?.length ? 'match.blockedIn' : 'match.allowedIn'
  return <p className="mt-1 text-[11px] text-white/40">{t(key, { countries: shown.join(', ') })}</p>
}

// ---- Key moments -----------------------------------------------------------

function eventLabel(e: MatchEvent): TranslationKey {
  const d = e.detail.toLowerCase()
  if (e.kind === 'goal') {
    if (d.includes('own')) return 'match.ownGoal'
    if (d.includes('missed')) return 'match.missedPenalty'
    if (d.includes('penalty')) return 'match.penalty'
    return 'match.goal'
  }
  if (e.kind === 'card') {
    if (d.includes('second')) return 'match.secondYellow'
    if (d.includes('red')) return 'match.redCard'
    return 'match.yellowCard'
  }
  return e.kind === 'sub' ? 'match.sub' : 'match.var'
}

function EventMark({ e }: { e: MatchEvent }) {
  const d = e.detail.toLowerCase()
  if (e.kind === 'card') {
    const colour = d.includes('red') || d.includes('second') ? 'bg-result-loss' : 'bg-fener-yellow'
    return <span className={`inline-block h-3.5 w-2.5 rounded-[2px] ${colour}`} />
  }
  if (e.kind === 'goal') {
    const missed = d.includes('missed')
    return (
      <span className={`font-display text-[13px] font-bold ${missed ? 'text-white/40 line-through' : 'text-fener-yellow'}`}>
        ●
      </span>
    )
  }
  if (e.kind === 'sub') return <span className="text-[13px] text-white/50">⇄</span>
  return <span className="text-[9px] font-bold tracking-[0.05em] text-white/50">VAR</span>
}

// Home side's moments sit on the left, away on the right, either side of the
// minute — the way a broadcast graphic lays out a match.
function Timeline({ events }: { events: MatchEvent[] }) {
  const { t } = useI18n()
  return (
    <ol className="overflow-hidden rounded-2xl border border-white/10 bg-fener-navy">
      {events.map((e, i) => {
        // Substitutions lead with the player coming on, "for" the one going off.
        const sub = e.kind === 'sub' && !!e.second
        const main = sub ? e.second! : e.player
        const extra = sub
          ? t('match.subFor', { name: e.player })
          : e.kind === 'goal' && e.second
            ? t('match.assist', { name: e.second })
            : e.kind === 'var'
              ? // The decision ("Penalty confirmed", "Goal cancelled") comes
                // only as the provider's English text, so it's shown as-is.
                e.detail || e.comment
              : e.comment
        const body = (
          <div className={`flex min-w-0 items-start gap-2 ${e.home ? '' : 'flex-row-reverse text-right'}`}>
            <span className="mt-0.5 flex w-4 shrink-0 justify-center">
              <EventMark e={e} />
            </span>
            <div className="min-w-0">
              <p className={`break-words text-sm leading-snug ${e.kind === 'goal' ? 'font-semibold' : 'text-white/85'}`}>{main}</p>
              <p className="break-words text-[11px] leading-snug text-white/45">{[t(eventLabel(e)), extra].filter(Boolean).join(' · ')}</p>
            </div>
          </div>
        )
        return (
          <li
            key={i}
            className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-white/[0.06] px-3.5 py-2.5 last:border-b-0"
          >
            <div className="min-w-0">{e.home && body}</div>
            <span className="w-9 text-center font-display text-sm font-bold text-white/60">{e.minute}′</span>
            <div className="min-w-0">{!e.home && body}</div>
          </li>
        )
      })}
    </ol>
  )
}

// ---- Stats -----------------------------------------------------------------
// The provider's stat names mapped to labels, in the order a broadcast shows
// them. Anything not listed is appended under its own name, so a new stat
// shows up rather than disappearing.
const STAT_ORDER: { name: string; key: TranslationKey; percent?: boolean; decimals?: number }[] = [
  { name: 'Ball Possession', key: 'stat.possession', percent: true },
  { name: 'expected_goals', key: 'stat.xg', decimals: 2 },
  { name: 'Total Shots', key: 'stat.shots' },
  { name: 'Shots on Goal', key: 'stat.shotsOnTarget' },
  { name: 'Shots off Goal', key: 'stat.shotsOffTarget' },
  { name: 'Blocked Shots', key: 'stat.shotsBlocked' },
  { name: 'Shots insidebox', key: 'stat.shotsInside' },
  { name: 'Shots outsidebox', key: 'stat.shotsOutside' },
  { name: 'Corner Kicks', key: 'stat.corners' },
  { name: 'Total passes', key: 'stat.passes' },
  { name: 'Passes accurate', key: 'stat.passesAccurate' },
  { name: 'Passes %', key: 'stat.passAccuracy', percent: true },
  { name: 'Fouls', key: 'stat.fouls' },
  { name: 'Free Kicks', key: 'stat.freeKicks' },
  { name: 'Offsides', key: 'stat.offsides' },
  { name: 'Goalkeeper Saves', key: 'stat.saves' },
  { name: 'Yellow Cards', key: 'stat.yellowCards' },
  { name: 'Red Cards', key: 'stat.redCards' },
]

interface StatRow {
  label: string
  home: number
  away: number
  percent?: boolean
  decimals?: number
}

function statRows(stats: MatchStat[], t: (k: TranslationKey) => string): StatRow[] {
  const byName = new Map(stats.map((s) => [s.name.toLowerCase(), s]))
  const rows: StatRow[] = []
  for (const spec of STAT_ORDER) {
    const s = byName.get(spec.name.toLowerCase())
    if (!s) continue
    byName.delete(spec.name.toLowerCase())
    rows.push({ label: t(spec.key), home: s.home, away: s.away, percent: spec.percent, decimals: spec.decimals })
  }
  // Pass accuracy, when the provider gives the two counts but not the ratio.
  const total = stats.find((s) => s.name === 'Total passes')
  const accurate = stats.find((s) => s.name === 'Passes accurate')
  if (!stats.some((s) => s.name === 'Passes %') && total && accurate && total.home > 0 && total.away > 0) {
    const at = rows.findIndex((r) => r.label === t('stat.passesAccurate'))
    rows.splice(at + 1, 0, {
      label: t('stat.passAccuracy'),
      home: Math.round((accurate.home / total.home) * 100),
      away: Math.round((accurate.away / total.away) * 100),
      percent: true,
    })
  }
  for (const s of byName.values()) rows.push({ label: s.name, home: s.home, away: s.away })
  return rows
}

function Stats({ stats, fixture }: { stats: MatchStat[]; fixture: Fixture }) {
  const { t, locale } = useI18n()
  const homeFener = isFener(fixture.home.id)
  const awayFener = isFener(fixture.away.id)
  const fmt = (n: number, row: StatRow) =>
    `${n.toLocaleString(locale, { minimumFractionDigits: row.decimals ?? 0, maximumFractionDigits: row.decimals ?? 0 })}${row.percent ? '%' : ''}`

  return (
    <div className="space-y-3.5 rounded-2xl border border-white/10 bg-fener-navy px-4 py-4">
      <div className="flex items-center justify-between gap-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-white/50">
        <span className="truncate">{fixture.home.short}</span>
        <span className="truncate">{fixture.away.short}</span>
      </div>
      {statRows(stats, t).map((row) => {
        const sum = row.home + row.away
        // Both zero (no red cards, say) → an even, dimmed split rather than NaN.
        const homeShare = sum > 0 ? (row.home / sum) * 100 : 50
        const lead = row.home === row.away ? null : row.home > row.away ? 'home' : 'away'
        return (
          <div key={row.label}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className={`font-display font-bold ${lead === 'home' ? 'text-white' : 'text-white/55'}`}>
                {fmt(row.home, row)}
              </span>
              <span className="truncate text-[11px] text-white/55">{row.label}</span>
              <span className={`font-display font-bold ${lead === 'away' ? 'text-white' : 'text-white/55'}`}>
                {fmt(row.away, row)}
              </span>
            </div>
            <div className={`flex h-1.5 gap-0.5 overflow-hidden rounded-full ${sum > 0 ? '' : 'opacity-30'}`}>
              <div
                className={`rounded-l-full ${homeFener ? 'bg-fener-yellow' : 'bg-white/60'}`}
                style={{ width: `${homeShare}%` }}
              />
              <div className={`flex-1 rounded-r-full ${awayFener ? 'bg-fener-yellow' : 'bg-white/25'}`} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ---- Line-ups --------------------------------------------------------------

function Lineup({ team, players }: { team: Team; players: LineupPlayer[] }) {
  const { t } = useI18n()
  const starters = players.filter((p) => !p.substitute)
  const subs = players.filter((p) => p.substitute)
  const row = (p: LineupPlayer) => (
    <li key={p.id || p.name} className="flex items-center gap-3 py-1.5">
      <span className="w-6 shrink-0 text-center font-display text-sm font-bold text-fener-yellow">{p.number ?? '–'}</span>
      <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
      <span className="shrink-0 truncate text-[11px] text-white/40">{p.position}</span>
    </li>
  )

  return (
    <div className="rounded-2xl border border-white/10 bg-fener-navy px-4 py-3">
      <div className="mb-1.5 flex items-center gap-2 border-b border-white/[0.08] pb-2.5">
        <TeamBadge team={team} size={20} highlight={isFener(team.id)} />
        <span className="truncate text-sm font-semibold">{team.name}</span>
      </div>
      {players.length ? (
        <>
          <ul>{starters.map(row)}</ul>
          {subs.length > 0 && (
            <>
              <p className="mt-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-white/40">
                {t('match.substitutes')}
              </p>
              <ul>{subs.map(row)}</ul>
            </>
          )}
        </>
      ) : (
        <p className="py-2 text-[11px] text-white/40">–</p>
      )}
    </div>
  )
}
