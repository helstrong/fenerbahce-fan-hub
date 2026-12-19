import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { loadSeason } from './api'
import type { CompetitionStandings, SeasonData } from './api'
import { SEASON } from './config'
import { useSport } from './SportContext'
import type { Sport } from './sports'

type Status = 'loading' | 'ready' | 'error'

interface SeasonContextValue {
  season: string
  setSeason: (s: string) => void
  seasons: string[]
  status: Status
  data: SeasonData | null
  error?: string
  /** Drops the current sport's cached seasons and refetches the one on screen. */
  refresh: () => void
}

const SeasonContext = createContext<SeasonContextValue | null>(null)

// A descending list of selectable seasons anchored to the configured default.
// Starts one season ahead of the default so the upcoming campaign (with its
// preseason friendlies) is reachable before its league table exists.
function buildSeasons(from: string, count = 12): string[] {
  const start = parseInt(from, 10)
  if (!Number.isFinite(start)) return [from]
  return Array.from({ length: count }, (_, i) => `${start + 1 - i}-${start + 2 - i}`)
}

// The selected season is shared by both sports — they use the same "YYYY-YYYY"
// seasons — so switching sport keeps you on the season you were browsing.
export function SeasonProvider({ children }: { children: ReactNode }) {
  const { sport, config } = useSport()
  const [season, setSeason] = useState(SEASON)
  const [state, setState] = useState<{ sport: Sport; status: Status; data: SeasonData | null; error?: string }>({
    sport,
    status: 'loading',
    data: null,
  })
  const cache = useRef<Map<string, SeasonData>>(new Map())
  const seasons = useMemo(() => buildSeasons(SEASON), [])
  // Bumped by refresh() to rerun the load effect after the cache is cleared.
  const [reloads, setReloads] = useState(0)

  const refresh = useCallback(() => {
    for (const key of [...cache.current.keys()]) if (key.startsWith(`${sport}:`)) cache.current.delete(key)
    setReloads((n) => n + 1)
  }, [sport])

  useEffect(() => {
    let cancelled = false
    const key = `${sport}:${season}`

    const cached = cache.current.get(key)
    if (cached) {
      setState({ sport, status: 'ready', data: cached })
      return
    }

    // Changing season keeps the previous season on screen while the next one
    // loads; changing sport doesn't, since the other sport's table would be
    // wrong rather than merely stale.
    setState((s) => (s.sport === sport ? { ...s, status: 'loading' } : { sport, status: 'loading', data: null }))
    loadSeason(config, season)
      .then((data) => {
        if (cancelled) return
        // A season with warnings is missing something, so it isn't kept:
        // revisiting it should try again rather than replay the gap.
        if (!data.warnings.length) cache.current.set(key, data)
        setState({ sport, status: 'ready', data })
      })
      .catch((e) => {
        if (!cancelled) setState({ sport, status: 'error', data: null, error: String(e?.message ?? e) })
      })

    return () => {
      cancelled = true
    }
  }, [sport, config, season, reloads])

  // Covers the render between a sport switch and the effect above clearing
  // the old sport's data.
  const { sport: _forSport, ...current } =
    state.sport === sport ? state : { sport, status: 'loading' as Status, data: null }

  return (
    <SeasonContext.Provider value={{ season, setSeason, seasons, refresh, ...current }}>
      {children}
    </SeasonContext.Provider>
  )
}

export function useSeason(): SeasonContextValue {
  const ctx = useContext(SeasonContext)
  if (!ctx) throw new Error('useSeason must be used within <SeasonProvider>')
  return ctx
}

// Tracks which competition tab/dropdown is active, defaulting to the first
// (Süper Lig, when present) and re-selecting it whenever the available
// competitions change — e.g. after switching season. Shared by any view that
// lets the user pick a competition (Standings page, Home's Table card).
export function useSelectedCompetition(
  competitions: CompetitionStandings[],
): [number | null, (id: number) => void] {
  const [id, setId] = useState<number | null>(null)

  useEffect(() => {
    if (!competitions.length) return
    if (id === null || !competitions.some((c) => c.competitionId === id)) {
      setId(competitions[0].competitionId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [competitions])

  return [id, setId]
}
