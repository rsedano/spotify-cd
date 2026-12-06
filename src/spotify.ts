// Pure Spotify helpers: no Orca, no network. src/worker.ts calls them; src/spotify.test.ts tests them.
import { createHash, randomBytes } from 'node:crypto'

export const SCOPES = [
  'user-read-playback-state',
  'user-read-currently-playing',
  'user-modify-playback-state',
  'user-read-recently-played'
]

export const ACCOUNTS = 'https://accounts.spotify.com'
export const API = 'https://api.spotify.com/v1'

export function redirectUriFor(port: number): string {
  return `http://127.0.0.1:${port}/callback`
}

const base64Url = (bytes: Buffer): string => bytes.toString('base64url')

/** A PKCE verifier, its S256 challenge and a state value for one login. */
export function createPkce(): { verifier: string; challenge: string; state: string } {
  const verifier = base64Url(randomBytes(48))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge, state: base64Url(randomBytes(16)) }
}

export function buildAuthorizeUrl(options: {
  clientId: string
  redirectUri: string
  challenge: string
  state: string
}): string {
  const params = new URLSearchParams({
    client_id: options.clientId,
    response_type: 'code',
    redirect_uri: options.redirectUri,
    code_challenge_method: 'S256',
    code_challenge: options.challenge,
    state: options.state,
    scope: SCOPES.join(' ')
  })
  return `${ACCOUNTS}/authorize?${params.toString()}`
}

export const isClientId = (value: string): boolean => /^[0-9a-f]{32}$/i.test(value)

export type SpotifyImage = { url?: unknown; width?: unknown }
type SpotifyItem = {
  id?: unknown
  duration_ms?: unknown
  name?: unknown
  type?: unknown
  artists?: { name?: unknown; id?: unknown }[]
  album?: { name?: unknown; images?: SpotifyImage[] }
  show?: { name?: unknown; publisher?: unknown; images?: SpotifyImage[] }
  images?: SpotifyImage[]
}
export type SpotifyPlayback = {
  is_playing?: unknown
  progress_ms?: unknown
  item?: SpotifyItem | null
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The image closest to 300 px wide: sharp on the disc and small enough to send to the panel. */
export function pickImage(images: SpotifyImage[] | undefined): string | null {
  const usable = (images ?? []).filter((image) => typeof image.url === 'string')
  if (usable.length === 0) return null
  const width = (image: SpotifyImage) => (typeof image.width === 'number' ? image.width : 300)
  usable.sort((a, b) => Math.abs(width(a) - 300) - Math.abs(width(b) - 300))
  return usable[0].url as string
}

/** Maps GET /me/player to what the panel shows; null when nothing is loaded. */
export function mapPlayback(playback: SpotifyPlayback | null): {
  playing: boolean
  track: SpotifyTrack | null
  progressMs: number
} {
  const item = playback?.item
  if (!item) return { playing: false, track: null, progressMs: 0 }
  const episode = item.type === 'episode'
  const track: SpotifyTrack = {
    id: text(item.id),
    name: text(item.name) || 'Unknown title',
    artists: episode
      ? text(item.show?.name) || text(item.show?.publisher)
      : (item.artists ?? []).map((artist) => text(artist.name)).filter(Boolean).join(', '),
    album: episode ? text(item.show?.name) : text(item.album?.name),
    durationMs: typeof item.duration_ms === 'number' ? item.duration_ms : 0,
    episode,
    mainArtist:
      !episode && text(item.artists?.[0]?.id) && text(item.artists?.[0]?.name)
        ? { id: text(item.artists?.[0]?.id), name: text(item.artists?.[0]?.name) }
        : null,
    artUrl: episode
      ? pickImage(item.images) ?? pickImage(item.show?.images)
      : pickImage(item.album?.images)
  }
  return {
    playing: playback?.is_playing === true,
    track,
    progressMs: typeof playback?.progress_ms === 'number' ? playback.progress_ms : 0
  }
}

/** Only Spotify's image CDNs: the worker must not fetch arbitrary URLs for the panel. */
export function isSpotifyImageUrl(value: string): boolean {
  try {
    const url = new URL(value)
    const host = url.hostname
    return (
      url.protocol === 'https:' &&
      (host === 'i.scdn.co' || host.endsWith('.scdn.co') || host.endsWith('.spotifycdn.com'))
    )
  } catch {
    return false
  }
}

/** A sentence for a failed Web API call. */
export function describeError(status: number, reason: string): string {
  if (status === 404 || reason === 'NO_ACTIVE_DEVICE')
    return 'No active device. Start playing something in the Spotify app first.'
  if (reason === 'PREMIUM_REQUIRED')
    return 'Spotify only allows play, pause, next and previous from apps for Premium accounts.'
  if (status === 403) return 'Spotify refused that control right now.'
  if (status === 429) return 'Spotify is rate limiting requests. Trying again shortly.'
  if (status >= 500) return 'Spotify is not answering right now.'
  return `Spotify answered ${status}${reason ? ` (${reason})` : ''}.`
}

export type SpotifyDevice = {
  id?: string | null
  name?: string
  type?: string
  is_active?: boolean
  is_restricted?: boolean
  volume_percent?: number | null
  supports_volume?: boolean
}

/** A device's volume, 0 to 100; null when Spotify cannot change it (some speakers and TVs). */
export function deviceVolume(device: SpotifyDevice): number | null {
  if (device.supports_volume === false || typeof device.volume_percent !== 'number') return null
  return clampVolume(device.volume_percent)
}

/** A whole number from 0 to 100. */
export const clampVolume = (percent: number): number => Math.min(100, Math.max(0, Math.round(percent)))

/** Lower case, straight apostrophes and no `.local`/`.lan` suffix, so names compare reliably. */
export const normalizeName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/\.(local|lan)$/, '')
    .trim()

const isWebPlayer = (device: SpotifyDevice) => /^web player/i.test(device.name ?? '')

/**
 * The Spotify Connect device that plays through this Mac: the Spotify app named after the Mac,
 * else the only Spotify app on a computer, else a web player (open.spotify.com in a browser).
 */
export function findThisMac(devices: SpotifyDevice[], macNames: string[]): SpotifyDevice | null {
  const names = new Set(macNames.map(normalizeName))
  const usable = devices.filter((device) => device.id && !device.is_restricted)
  const computers = usable.filter((device) => device.type === 'Computer' && !isWebPlayer(device))
  return (
    computers.find((device) => names.has(normalizeName(device.name ?? ''))) ??
    (computers.length === 1 ? computers[0] : null) ??
    usable.find(isWebPlayer) ??
    null
  )
}
