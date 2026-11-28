import { assert, test } from 'orca/testing'
import { currentLine, findLyrics, karaokeWords, parseLrc, toLyrics, wordFill } from './lyrics'

test('parses LRC, with several stamps on a line and blank lines', () => {
  const lines = parseLrc('[ar: someone]\n[00:12.50] First\n[00:05.00][01:00.00] Chorus\n[00:20.000]\nno stamp')
  assert.deepEqual(lines, [
    { timeMs: 5000, text: 'Chorus' },
    { timeMs: 12500, text: 'First' },
    { timeMs: 20000, text: '' },
    { timeMs: 60000, text: 'Chorus' }
  ])
})

test('finds the line being sung', () => {
  const lines = parseLrc('[00:05.00]a\n[00:10.00]b\n[00:15.00]c')
  assert.equal(currentLine(lines, 0), -1)
  assert.equal(currentLine(lines, 5000), 0)
  assert.equal(currentLine(lines, 12000), 1)
  assert.equal(currentLine(lines, 99000), 2)
})

test('prefers synced lyrics, then plain, then instrumental', () => {
  assert.equal(toLyrics({ syncedLyrics: '[00:01.00]hi', plainLyrics: 'hi' }).kind, 'synced')
  assert.deepEqual(toLyrics({ syncedLyrics: '', plainLyrics: ' hi \n' }), { kind: 'plain', text: 'hi' })
  assert.deepEqual(toLyrics({ instrumental: true }), { kind: 'instrumental' })
  assert.deepEqual(toLyrics(null), { kind: 'none' })
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const song = { name: 'Low Tide', artist: 'Coastline Club', album: 'Low Tide', durationMs: 201_400 }

test('asks LRCLIB for an exact match first', async () => {
  const urls: string[] = []
  const lyrics = await findLyrics(song, (async (url: string) => {
    urls.push(url)
    return json({ syncedLyrics: '[00:01.00]Waves' })
  }) as unknown as typeof fetch)
  assert.equal(lyrics.kind, 'synced')
  const params = new URL(urls[0]).searchParams
  assert.equal(params.get('track_name'), 'Low Tide')
  assert.equal(params.get('duration'), '201')
  assert.equal(urls.length, 1)
})

test('falls back to a search near the song length, preferring synced', async () => {
  const lyrics = await findLyrics(song, (async (url: string) =>
    url.includes('/get?')
      ? json({ code: 404 }, 404)
      : json([
          { duration: 330, syncedLyrics: '[00:01.00]Wrong length' },
          { duration: 200, plainLyrics: 'Plain only' },
          { duration: 202, syncedLyrics: '[00:01.00]Right one' }
        ])) as unknown as typeof fetch)
  assert.deepEqual(lyrics, { kind: 'synced', lines: [{ timeMs: 1000, text: 'Right one' }] })
})

test('reports none when nothing matches', async () => {
  const lyrics = await findLyrics(song, (async (url: string) =>
    url.includes('/get?') ? json({}, 404) : json([])) as unknown as typeof fetch)
  assert.deepEqual(lyrics, { kind: 'none' })
})

test('reads word timings from enhanced LRC', () => {
  const [line] = parseLrc('[00:12.00]<00:12.00>Hello <00:12.50>big <00:13.20>world')
  assert.equal(line.text, 'Hello big world')
  assert.deepEqual(line.words, [
    { timeMs: 12000, text: 'Hello' },
    { timeMs: 12500, text: 'big' },
    { timeMs: 13200, text: 'world' }
  ])
  const words = karaokeWords(line, 16000)
  assert.deepEqual(words.map((word) => [word.startMs, Math.round(word.endMs)]), [
    [12000, 12500],
    [12500, 13200],
    [13200, 15800]
  ])
})

test('spreads untimed words over the line by length, in order', () => {
  const words = karaokeWords({ timeMs: 10000, text: 'a bb cccc' }, 14000)
  assert.deepEqual(words.map((word) => word.text), ['a', 'bb', 'cccc'])
  assert.equal(words[0].startMs, 10000)
  for (let i = 1; i < words.length; i++) assert.equal(words[i].startMs, words[i - 1].endMs)
  assert.ok(words[2].endMs - words[2].startMs > words[0].endMs - words[0].startMs)
  assert.ok(words[2].endMs <= 14000)
})

test('finishes a line before a long instrumental gap', () => {
  const words = karaokeWords({ timeMs: 0, text: 'Do you have to know me' }, 30000)
  assert.ok(words[words.length - 1].endMs < 5000)
})

test('fills a word from 0 to 1 while it is sung', () => {
  const word = { text: 'x', startMs: 1000, endMs: 2000 }
  assert.equal(wordFill(word, 500), 0)
  assert.equal(wordFill(word, 1500), 0.5)
  assert.equal(wordFill(word, 2500), 1)
  assert.deepEqual(karaokeWords({ timeMs: 0, text: '' }, 1000), [])
})
