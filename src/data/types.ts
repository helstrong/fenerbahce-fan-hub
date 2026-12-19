export type FixtureStatus = 'finished' | 'upcoming' | 'live'

export interface Team {
  id: string
  name: string
  short: string
  badge?: string // crest image URL
}

export interface Fixture {
  id: string
  competition: string
  date: string // ISO date-time
  home: Team
  away: Team
  homeScore: number | null
  awayScore: number | null
  status: FixtureStatus
  venue: string
  round?: string // matchday / round number
  thumb?: string // match poster image URL
  video?: string // highlights URL (YouTube), where the provider has one
}

// ---- Match centre --------------------------------------------------------
// What happened in one finished match. Coverage depends on the competition:
// football carries a timeline everywhere, UEFA matches add team stats and
// lineups, and basketball has none of these (only a highlights video).

export type MatchEventKind = 'goal' | 'card' | 'sub' | 'var'

export interface MatchEvent {
  minute: number
  kind: MatchEventKind
  /** Provider's detail text, e.g. "Normal Goal", "Own Goal", "Penalty", "Yellow Card", "Red Card". */
  detail: string
  home: boolean
  /** Scorer, booked player, or the player coming off for a substitution. */
  player: string
  /** Assist for a goal, or the player coming on for a substitution. */
  second?: string
  /** Reason for a card, where given. */
  comment?: string
}

export interface MatchStat {
  /** Provider's stat name, e.g. "Ball Possession", "expected_goals". */
  name: string
  home: number
  away: number
}

export interface LineupPlayer {
  id: string
  name: string
  number?: string
  position: string
  substitute: boolean
}

/** A highlights video found by the server (see server/highlights.js). */
export interface Highlight {
  url: string
  title?: string
  /** The YouTube channel it came from, for attribution. */
  channel?: string
  /** False when the uploader has turned off embedding — link out instead. */
  embeddable?: boolean
  /** ISO country codes where the uploader blocks it (beIN blocks Turkey). */
  blockedIn?: string[]
  /** ISO country codes it's limited to, when the uploader allows only some. */
  allowedIn?: string[]
}

export interface MatchDetail {
  /** The match itself, when the provider returned it (always, in practice). */
  fixture?: Fixture
  events: MatchEvent[]
  stats: MatchStat[]
  lineups: { home: LineupPlayer[]; away: LineupPlayer[] }
}

export interface Standing {
  rank: number
  team: Team
  played: number
  won: number
  drawn: number // always 0 in basketball
  lost: number
  gf: number // goals in football, points scored in basketball
  ga: number
  points: number // league points in football; basketball ranks on wins, so this is the win count
  form?: string // last 5 results, e.g. "DWWLD"
}

// Football's four lines and basketball's three groups. "Forward" is shared:
// it means a striker in one sport and a wing/post player in the other, but the
// squad filters are per sport (see pages/Squad), so the two never mix.
export type FootballPosition = 'Goalkeeper' | 'Defender' | 'Midfielder' | 'Forward'
export type BasketballPosition = 'Guard' | 'Forward' | 'Center'
export type Position = FootballPosition | BasketballPosition

// The free tier carries player bio only (no match stats), so this is who they
// are rather than how they've performed.
export interface Player {
  id: string
  name: string
  /** As printed on the shirt ("0" and "00" are real numbers); null when unknown. */
  number: string | null
  position: Position
  nationality: string
  age: number
  photo?: string // cutout/thumbnail image URL
  foot?: string // preferred side, e.g. "Right"
  height?: string // e.g. "173 cm"
  weight?: string // e.g. "148 lbs"
  birthplace?: string
  signing?: string // e.g. "on Loan (Al-Ahli)"
  description?: string
}

// Career history, loaded on demand when a squad row is expanded. This provider
// publishes no per-match statistics for this league, so "stats" here means
// career aggregates per club (appearances and goals) plus honours won — who a
// player has been, rather than how they've performed this season.
export interface PlayerSpell {
  team: string
  badge?: string
  joined?: string
  departed?: string
  appearances?: number
  goals?: number
}

export interface PlayerHonour {
  honour: string
  team?: string
  seasons: string[]
}

export interface PlayerCareer {
  spells: PlayerSpell[]
  honours: PlayerHonour[]
}

// Club identity / profile from lookupteam.
export interface ClubProfile {
  name: string
  altName?: string
  nicknames?: string
  formedYear?: string
  stadium?: string
  capacity?: string
  location?: string
  country?: string
  description?: string
  competitions?: string[] // leagues/cups the club plays in
  badge?: string
  logo?: string
  banner?: string
  fanart?: string[]
  website?: string
  facebook?: string
  twitter?: string
  instagram?: string
  youtube?: string
}

export interface Kit {
  season: string
  type: string // "1st", "2nd", ...
  image: string
}

// Where a match can be watched. `region` is a short tag for the chip — 'TR',
// 'INT', or a country code derived from the provider's country name.
export interface Broadcast {
  region: string
  channel: string
  logo?: string
}

// From a curated, trusted-source-filtered news feed — see server/news.js.
export interface NewsItem {
  title: string
  link: string
  source: string
  publishedAt: string | null // ISO date-time
}

// Everything the UI needs for one render, loaded together at app start.
export interface AppData {
  club?: ClubProfile
  standings: Standing[]
  results: Fixture[]
  upcoming: Fixture[]
  players: Player[]
  kits: Kit[]
  news: NewsItem[]
  live: boolean
  warnings: string[]
}
