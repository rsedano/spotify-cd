// Lyrics from LRCLIB (https://lrclib.net): free, open, no key. Pure helpers plus one fetcher
// that takes `fetch` as an argument so tests can stub it.

export const LRCLIB = 'https://lrclib.net/api'
export const USER_AGENT = 'CD Player for Spotify (https://github.com/rsedano/spotify-cd)'

export type LyricLine = { timeMs: number; text: string }
export type Lyrics =
  | { kind: 'synced'; lines: LyricLine[] }
  | { kind: 'plain'; text: string }
  | { kind: 'instrumental' }
  | { kind: 'none' }

type LrclibRecord = {
  trackName?: unknown
  artistName?: unknown
  duration?: unknown
  instrumental?: unknown
  plainLyrics?: unknown
  syncedLyrics?: unknown
}

/** Parses LRC text: `[mm:ss.xx] line`, several stamps per line allowed. Sorted by time. */
export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)]
    if (stamps.length === 0) continue
    const text = raw.replace(/\[[^\]]*\]/g, '').trim()
    for (const [, minutes, seconds] of stamps) {
      const timeMs = Math.round((Number(minutes) * 60 + Number(seconds.replace(':', '.'))) * 1000)
      if (Number.isFinite(timeMs)) lines.push({ timeMs, text })
    }
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs)
}

/** The index of the line playing at `positionMs`, or -1 before the first line. */
export function currentLine(lines: LyricLine[], positionMs: number): number {
  let low = 0
  let high = lines.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (lines[middle].timeMs <= positionMs) {
      found = middle
      low = middle + 1
    } else high = middle - 1
  }
  return found
}

export function toLyrics(record: LrclibRecord | null | undefined): Lyrics {
  if (!record) return { kind: 'none' }
  if (typeof record.syncedLyrics === 'string' && record.syncedLyrics.trim()) {
    const lines = parseLrc(record.syncedLyrics)
    if (lines.some((line) => line.text)) return { kind: 'synced', lines }
  }
  if (typeof record.plainLyrics === 'string' && record.plainLyrics.trim()) {
    return { kind: 'plain', text: record.plainLyrics.trim() }
  }
  if (record.instrumental === true) return { kind: 'instrumental' }
  return { kind: 'none' }
}

const rank = (record: LrclibRecord) =>
  typeof record.syncedLyrics === 'string' && record.syncedLyrics ? 2 : record.plainLyrics ? 1 : 0

/**
 * Looks the song up: first an exact match on title, artist, album and length, then a search
 * that keeps results within 3 seconds of the length, preferring synced lyrics.
 */
export async function findLyrics(
  song: { name: string; artist: string; album: string; durationMs: number },
  fetcher: typeof fetch
): Promise<Lyrics> {
  const headers = { 'User-Agent': USER_AGENT, 'Lrclib-Client': USER_AGENT }
  const seconds = Math.round(song.durationMs / 1000)
  const exact = new URLSearchParams({
    track_name: song.name,
    artist_name: song.artist,
    album_name: song.album,
    duration: String(seconds)
  })
  const response = await fetcher(`${LRCLIB}/get?${exact.toString()}`, { headers })
  if (response.ok) {
    const lyrics = toLyrics((await response.json()) as LrclibRecord)
    if (lyrics.kind !== 'none') return lyrics
  } else if (response.status !== 404) {
    throw new Error(`LRCLIB answered ${response.status}`)
  }

  const query = new URLSearchParams({ track_name: song.name, artist_name: song.artist })
  const search = await fetcher(`${LRCLIB}/search?${query.toString()}`, { headers })
  if (!search.ok) throw new Error(`LRCLIB answered ${search.status}`)
  const records = ((await search.json()) as LrclibRecord[]).filter(
    (record) =>
      !seconds || typeof record.duration !== 'number' || Math.abs(record.duration - seconds) <= 3
  )
  records.sort((a, b) => rank(b) - rank(a))
  return toLyrics(records[0])
}
