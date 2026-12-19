// Pulls the video id out of the YouTube URL forms the data source uses
// (watch?v=, youtu.be/, /embed/, /shorts/). Anything else returns null, and the
// caller falls back to a plain link instead of an embed.
export function youTubeId(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const host = u.hostname.replace(/^www\.|^m\./, '')
  let id: string | null = null
  if (host === 'youtu.be') id = u.pathname.slice(1)
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v') ?? u.pathname.match(/^\/(?:embed|shorts)\/([^/?#]+)/)?.[1] ?? null
  }
  // Ids are 11 characters of [A-Za-z0-9_-]; checking stops anything odd being
  // spliced into the embed URL.
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

// The privacy-enhanced domain: YouTube sets no cookies until the viewer plays.
export const youTubeEmbedUrl = (id: string) => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`

export const youTubeThumbUrl = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
