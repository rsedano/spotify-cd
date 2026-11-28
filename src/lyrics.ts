// Lyrics from LRCLIB (https://lrclib.net): free, open, no key. Pure helpers plus one fetcher
// that takes `fetch` as an argument so tests can stub it.

export const LRCLIB = 'https://lrclib.net/api'
export const USER_AGENT = 'CD Player for Spotify (https://github.com/rsedano/spotify-cd)'

export type LyricWord = { timeMs: number; text: string }
/** `words` only when the lyrics time each word (enhanced LRC: `<mm:ss.xx>word`). */
export type LyricLine = { timeMs: number; text: string; words?: LyricWord[] }
/** A word of the current line and when the singer starts and finishes it. */
export type KaraokeWord = { text: string; startMs: number; endMs: number }

const STAMP = /(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)/
const toMs = (minutes: string, seconds: string) =>
  Math.round((Number(minutes) * 60 + Number(seconds.replace(':', '.'))) * 1000)

/** Word timings from enhanced LRC text such as `<00:12.00>Hello <00:12.50>world`. */
function parseWords(text: string): LyricWord[] | undefined {
  const parts = text.split(/<(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)>/)
  if (parts.length < 3) return undefined
  const words: LyricWord[] = []
  for (let i = 1; i < parts.length; i += 2) {
    const [, minutes, seconds] = parts[i].match(STAMP) ?? []
    const word = parts[i + 1]?.trim()
    if (minutes !== undefined && word) words.push({ timeMs: toMs(minutes, seconds), text: word })
  }
  return words.length > 0 ? words : undefined
}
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
    const body = raw.replace(/\[[^\]]*\]/g, '')
    const words = parseWords(body)
    const text = body.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
    for (const [, minutes, seconds] of stamps) {
      const timeMs = toMs(minutes, seconds)
      if (Number.isFinite(timeMs)) lines.push(words ? { timeMs, text, words } : { timeMs, text })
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

/** Roughly how long singing takes per character, for lines without word timings. */
const MS_PER_CHAR = 70

/**
 * When each word of a line is sung. Timed words use their own stamps. Otherwise the line's
 * words share its singing time by length; that time is the gap to the next line, cut short
 * so a long instrumental break does not stretch the last words.
 */
export function karaokeWords(line: LyricLine, nextTimeMs: number | null): KaraokeWord[] {
  const gap = Math.max(400, (nextTimeMs ?? line.timeMs + 6000) - line.timeMs)
  if (line.words?.length) {
    return line.words.map((word, i) => {
      const next = line.words?.[i + 1]?.timeMs ?? line.timeMs + gap * 0.95
      return { text: word.text, startMs: word.timeMs, endMs: Math.max(word.timeMs + 80, next) }
    })
  }
  const texts = line.text.split(/\s+/).filter(Boolean)
  if (texts.length === 0) return []
  const chars = texts.reduce((sum, word) => sum + word.length + 1, 0)
  const singing = Math.min(gap * 0.92, Math.max(1200, chars * MS_PER_CHAR))
  let at = line.timeMs
  return texts.map((text) => {
    const span = (singing * (text.length + 1)) / chars
    const word = { text, startMs: at, endMs: at + span }
    at += span
    return word
  })
}

/** How much of a word is sung at `positionMs`, from 0 to 1. */
export const wordFill = (word: KaraokeWord, positionMs: number): number =>
  Math.min(1, Math.max(0, (positionMs - word.startMs) / (word.endMs - word.startMs)))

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
