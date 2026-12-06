// Runs src/worker.ts's activate(orca) over a mock host, with Spotify's HTTP API stubbed.
import { request as httpRequest } from 'node:http'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const CLIENT = '0123456789abcdef0123456789abcdef'
const MAC_NAME = 'Alex’s MacBook Pro'

// Never run scutil, launch Spotify or take the real MCP port from tests.
main.system.mcpPort = 40_000 + Math.floor(Math.random() * 20_000)
let started: string[] = []
main.system.macNames = async () => [MAC_NAME]
main.system.readLocalPlayer = async () => null
main.system.startAudioHelper = async () => {
  throw Object.assign(new Error('not in tests'), { code: 'unsupported' })
}
main.system.startPlayer = async () => {
  started.push('start')
  return 'none'
}
// This Mac's sound outputs, as the native helper would answer them.
let selected: string[] = []
let opened: string[] = []
main.system.macOutputs = async (args: string[]) => {
  if (args[0] === 'list') {
    return [
      { id: 'ca:speakers', name: 'MacBook Pro Speakers', kind: 'builtin', active: true, connected: true },
      { id: 'ca:hdmi', name: 'Monitor', kind: 'display', active: false, connected: true }
    ]
  }
  if (args[0] === 'current') return [{ id: 'bt:aa', name: 'AirPods Pro', kind: 'bluetooth', active: true, connected: true }]
  if (args[0] === 'bluetooth') return [{ id: 'bt:aa', name: 'AirPods Pro', kind: 'bluetooth', active: false, connected: false }]
  if (args[0] === 'airplay') throw new Error('no network')
  selected.push(args[1])
  return { ok: true }
}
main.system.openSettings = async (url: string) => {
  opened.push(url)
}
type Call = { method: string; url: string; body?: string }

function stubSpotify(routes: Record<string, (call: Call) => Response>): Call[] {
  const calls: Call[] = []
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: String(input), body: init?.body?.toString() }
    calls.push(call)
    const path = call.url.replace(/^https:\/\/[^/]+/, '').split('?')[0]
    const route = routes[`${call.method} ${path}`]
    if (!route) return new Response('{}', { status: 500 })
    return route(call)
  }) as typeof fetch
  return calls
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const loggedIn = {
  refreshToken: 'r1',
  accessToken: 'a1',
  accessExpiresAt: String(Date.now() + 600_000)
}

test('asks for a Client ID before anything else', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: '' } }) })
  const state = await worker.request('player.state')
  assert.equal(state.connection, 'needs-client-id')
  assert.equal(state.redirectUri, 'http://127.0.0.1:8888/callback')
  await worker.deactivate()
})

test('reports disconnected when no refresh token is stored', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT } }) })
  assert.equal((await worker.request('player.state')).connection, 'disconnected')
  await worker.deactivate()
})

test('shows the playing track', async () => {
  stubSpotify({
    'GET /v1/me/player': () =>
      json({
        is_playing: true,
        item: {
          id: 't',
          name: 'Song',
          type: 'track',
          artists: [{ name: 'Artist' }],
          album: { name: 'Album', images: [{ url: 'https://i.scdn.co/image/x', width: 300 }] }
        }
      })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const state = await worker.request('player.state')
  assert.equal(state.connection, 'connected')
  assert.equal(state.playing, true)
  assert.equal(state.track?.name, 'Song')
  assert.equal(state.track?.artUrl, 'https://i.scdn.co/image/x')
  await worker.deactivate()
})

test('refreshes an expired token and keeps the rotated refresh token', async () => {
  const calls = stubSpotify({
    'POST /api/token': () => json({ access_token: 'a2', expires_in: 3600, refresh_token: 'r2' }),
    'GET /v1/me/player': () => new Response(null, { status: 204 })
  })
  const host = mockHost({
    settings: { clientId: CLIENT },
    secrets: { ...loggedIn, accessExpiresAt: '0' }
  })
  const worker = await mountWorker(main, { host })
  const state = await worker.request('player.state')
  assert.equal(state.connection, 'connected')
  assert.equal(state.track, null)
  assert.ok(calls[0].body?.includes('grant_type=refresh_token'))
  assert.equal(host.data().secrets?.refreshToken, 'r2')
  assert.equal(host.data().secrets?.accessToken, 'a2')
  await worker.deactivate()
})

test('pause answers a paused state; no device gives a clear message', async () => {
  stubSpotify({
    'PUT /v1/me/player/pause': () => new Response(null, { status: 204 }),
    'POST /v1/me/player/next': () =>
      json({ error: { status: 404, message: 'x', reason: 'NO_ACTIVE_DEVICE' } }, 404),
    'GET /v1/me/player': () => json({ is_playing: true, item: { id: 't', name: 'Song' } })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const paused = await worker.request('player.control', { action: 'pause' })
  assert.equal(paused.playing, false)
  assert.equal(paused.message, null)
  const next = await worker.request('player.control', { action: 'next' })
  assert.match(next.message ?? '', /No active device/)
  await worker.deactivate()
})

test('art.get returns a data URL and refuses other hosts', async () => {
  stubSpotify({
    'GET /image/x': () =>
      new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg' } })
  })
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT } }) })
  const { dataUrl } = await worker.request('art.get', { url: 'https://i.scdn.co/image/x' })
  assert.equal(dataUrl, 'data:image/jpeg;base64,AQID')
  await assert.rejects(worker.request('art.get', { url: 'https://example.com/a.jpg' }))
  await worker.deactivate()
})

test('auth.start saves the Client ID and answers the Spotify login URL', async () => {
  const host = mockHost({ settings: { clientId: '', port: 18_765 } })
  const worker = await mountWorker(main, { host })
  await assert.rejects(worker.request('auth.start', { clientId: 'bad' }))
  const { url } = await worker.request('auth.start', { clientId: CLIENT })
  const login = new URL(url)
  assert.equal(login.searchParams.get('client_id'), CLIENT)
  assert.equal(login.searchParams.get('redirect_uri'), 'http://127.0.0.1:18765/callback')
  assert.equal(host.data().settings?.clientId, CLIENT)
  await worker.request('auth.disconnect')
  await worker.deactivate()
})

const phone = { id: 'p', name: 'iPhone', type: 'Smartphone', is_active: true }
const mac = { id: 'm', name: MAC_NAME, type: 'Computer', is_active: false }

test('says when playback is on another device, and moves it to this Mac', async () => {
  let active = phone
  const calls = stubSpotify({
    'GET /v1/me/player': () =>
      json({ is_playing: true, device: active, item: { id: 't', name: 'Song' } }),
    'GET /v1/me/player/devices': () => json({ devices: [phone, mac] }),
    'PUT /v1/me/player': () => {
      active = mac
      return new Response(null, { status: 204 })
    }
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const before = await worker.request('player.state')
  assert.deepEqual(before.device, { name: 'iPhone', type: 'Smartphone', isThisMac: false, volume: null })

  const after = await worker.request('player.toMac')
  const transfer = calls.find((call) => call.method === 'PUT' && call.url.endsWith('/me/player'))
  assert.deepEqual(JSON.parse(transfer?.body ?? '{}'), { device_ids: ['m'], play: true })
  assert.equal(after.device?.isThisMac, true)
  assert.equal(after.message, null)
  await worker.deactivate()
})

test('play with no active device starts on this Mac', async () => {
  const calls = stubSpotify({
    'PUT /v1/me/player/play': () =>
      json({ error: { status: 404, message: 'x', reason: 'NO_ACTIVE_DEVICE' } }, 404),
    'GET /v1/me/player/devices': () => json({ devices: [mac] }),
    'PUT /v1/me/player': () => new Response(null, { status: 204 }),
    'GET /v1/me/player': () => json({ is_playing: true, device: { ...mac, is_active: true } })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const state = await worker.request('player.control', { action: 'play' })
  assert.ok(calls.some((call) => call.method === 'PUT' && call.url.endsWith('/me/player')))
  assert.equal(state.device?.isThisMac, true)
  await worker.deactivate()
})

test('asks to open Spotify when this Mac has no player and none can start', async () => {
  started = []
  stubSpotify({
    'GET /v1/me/player/devices': () => json({ devices: [phone] }),
    'GET /v1/me/player': () => json({ is_playing: true, device: phone })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const state = await worker.request('player.toMac')
  assert.deepEqual(started, ['start'])
  assert.match(state.message ?? '', /Open Spotify on this Mac/)
  await worker.deactivate()
})

/** Calls the worker's MCP server as an agent would. */
function rpc(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: main.system.mcpPort,
        path: '/mcp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }
      },
      (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null }))
      }
    )
    request.on('error', reject)
    request.end(JSON.stringify(body))
  })
}

const listening = () => new Promise((resolve) => setTimeout(resolve, 50))

test('agents can list the Spotify tools; browsers are refused', async () => {
  stubSpotify({ 'GET /v1/me/player': () => new Response(null, { status: 204 }) })
  const worker = await mountWorker(main, {
    host: mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  })
  await listening()
  const init = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }
  })
  assert.equal(init.body.result.protocolVersion, '2025-06-18')
  assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.deepEqual(
    list.body.result.tools.map((tool: { name: string }) => tool.name),
    ['spotify_play', 'spotify_queue', 'spotify_search', 'spotify_control', 'spotify_volume', 'spotify_devices', 'spotify_transfer', 'spotify_now_playing']
  )
  const browser = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { Origin: 'https://evil.example' })
  assert.equal(browser.status, 403)
  await worker.deactivate()
})

test('spotify_play searches and plays the best match on this Mac', async () => {
  const calls = stubSpotify({
    'GET /v1/me/player': () => new Response(null, { status: 204 }),
    'GET /v1/search': () =>
      json({
        tracks: {
          items: [{ uri: 'spotify:track:abc', name: 'Midnight City', artists: [{ name: 'M83' }] }]
        }
      }),
    'GET /v1/me/player/devices': () => json({ devices: [phone, mac] }),
    'PUT /v1/me/player/play': () => new Response(null, { status: 204 })
  })
  const worker = await mountWorker(main, {
    host: mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  })
  await listening()
  const answer = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'spotify_play', arguments: { query: 'midnight city m83' } }
  })
  assert.equal(answer.body.result.isError, undefined)
  assert.equal(answer.body.result.content[0].text, 'Playing Midnight City by M83 on this Mac.')
  const searchCall = calls.find((call) => call.url.includes('/v1/search'))
  assert.equal(new URL(searchCall?.url ?? '').searchParams.get('q'), 'midnight city m83')
  const play = calls.find((call) => call.method === 'PUT' && call.url.includes('/me/player/play'))
  assert.equal(new URL(play?.url ?? '').searchParams.get('device_id'), 'm')
  assert.deepEqual(JSON.parse(play?.body ?? '{}'), { uris: ['spotify:track:abc'] })
  await worker.deactivate()
})

test('tools say so when Spotify is not connected', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT } }) })
  await listening()
  const answer = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'spotify_play', arguments: { query: 'anything' } }
  })
  assert.equal(answer.body.result.isError, true)
  assert.match(answer.body.result.content[0].text, /not connected/)
  await worker.deactivate()
})

test('lyrics.get asks LRCLIB once per song and caches it', async () => {
  const calls = stubSpotify({
    'GET /api/get': () => json({ syncedLyrics: '[00:01.00]Waves\n[00:04.00]Again' })
  })
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT } }) })
  const song = { id: 't', name: 'Low Tide', artists: 'Coastline Club, Guest', album: 'Low Tide', durationMs: 200_000 }
  const first = await worker.request('lyrics.get', song)
  assert.equal(first.kind, 'synced')
  await worker.request('lyrics.get', song)
  const lyricCalls = calls.filter((call) => call.url.includes('lrclib.net'))
  assert.equal(lyricCalls.length, 1)
  assert.equal(new URL(lyricCalls[0].url).searchParams.get('artist_name'), 'Coastline Club')
  await worker.deactivate()
})

test('player.position reads the Spotify app on this Mac, and answers null when it cannot', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT } }) })
  assert.equal(await worker.request('player.position'), null)
  main.system.readLocalPlayer = async () => ({
    uri: 'spotify:track:7MywHtSabWIzoj30WhGdfk',
    positionMs: 117_288,
    playing: true,
    sampledAt: 1_000
  })
  assert.deepEqual(await worker.request('player.position'), {
    trackId: '7MywHtSabWIzoj30WhGdfk',
    positionMs: 117_288,
    playing: true,
    sampledAt: 1_000
  })
  main.system.readLocalPlayer = async () => null
  await worker.deactivate()
})

test('the Web API state says when Spotify measured the position', async () => {
  stubSpotify({ 'GET /v1/me/player': () => json({ is_playing: true, progress_ms: 5000, item: { id: 't', name: 'Song' } }) })
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn }) })
  const before = Date.now()
  const state = await worker.request('player.state')
  assert.equal(state.progressMs, 5000)
  assert.ok(state.sampledAt >= before - 5 && state.sampledAt <= Date.now())
  await worker.deactivate()
})

test('audio.start answers the music wave status', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT } }) })
  assert.deepEqual(await worker.request('audio.start'), { state: 'starting' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  const status = await worker.request('audio.start')
  assert.equal(status.state, 'unavailable')
  assert.equal(status.reason, 'unsupported')
  await worker.deactivate()
})

test('lists the devices with this Mac first and moves playback to the one chosen', async () => {
  const speaker = { id: 's', name: 'Kitchen', type: 'Speaker', is_active: false }
  let active = phone
  const calls = stubSpotify({
    'GET /v1/me/player/devices': () => json({ devices: [phone, speaker, mac] }),
    'GET /v1/me/player': () => json({ is_playing: true, device: active, item: { id: 't', name: 'Song' } }),
    'PUT /v1/me/player': () => {
      active = speaker
      return new Response(null, { status: 204 })
    }
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const devices = await worker.request('player.devices')
  assert.deepEqual(
    devices.map((device) => [device.id, device.isThisMac, device.active]),
    [['m', true, false], ['p', false, true], ['s', false, false]]
  )
  const after = await worker.request('player.transfer', { deviceId: 's' })
  const transfer = calls.find((call) => call.method === 'PUT' && call.url.endsWith('/me/player'))
  assert.deepEqual(JSON.parse(transfer?.body ?? '{}'), { device_ids: ['s'], play: true })
  assert.equal(after.device?.name, 'Kitchen')
  await worker.deactivate()
})

test('offers this Mac even when Spotify is not open on it', async () => {
  stubSpotify({ 'GET /v1/me/player/devices': () => json({ devices: [phone] }) })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const devices = await worker.request('player.devices')
  assert.deepEqual(devices[0], { id: 'this-mac', name: 'This Mac', type: 'Computer', active: false, isThisMac: true })
  await worker.deactivate()
})

test('lists this Mac\'s sound outputs, and plays through the one chosen', async () => {
  selected = []
  opened = []
  stubSpotify({
    'GET /v1/me/player/devices': () => json({ devices: [mac] }),
    'GET /v1/me/player': () => json({ is_playing: true, device: { ...mac, is_active: true }, item: { id: 't', name: 'Song' } })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const outputs = await worker.request('output.list')
  // AirPlay failing to list leaves the others; connected outputs come first.
  assert.deepEqual(outputs.map((output) => output.id), ['ca:speakers', 'ca:hdmi', 'bt:aa'])

  const state = await worker.request('output.select', { id: 'bt:aa', name: 'AirPods Pro' })
  assert.deepEqual(selected, ['bt:aa'])
  assert.equal(state.message, null)
  // The state names the output this Mac plays through.
  assert.deepEqual(state.device?.output, { name: 'AirPods Pro', kind: 'bluetooth' })

  // macOS lets only its Sound settings switch to AirPlay, so that is opened with a hint.
  const airplay = await worker.request('output.select', { id: 'ap:Living Room', name: 'Living Room' })
  assert.equal(opened.length, 1)
  assert.match(airplay.message ?? '', /Choose Living Room under Output in Sound settings/)
  await worker.deactivate()
})

test('artists.recent lists the last artists played, once each, with their photos', async () => {
  const played = (id: string, name: string) => ({
    track: { artists: [{ id, name, uri: `spotify:artist:${id}` }], album: { images: [{ url: `https://i.scdn.co/image/cover-${id}`, width: 300 }] } }
  })
  const calls = stubSpotify({
    'GET /v1/me/player/recently-played': () =>
      json({ items: [played('a', 'Sam Fender'), played('b', 'Noah Kahan'), played('a', 'Sam Fender'), played('c', 'M83')] }),
    'GET /v1/artists/a': () => json({ images: [{ url: 'https://i.scdn.co/image/photo-a', width: 320 }] }),
    'GET /v1/artists/b': () => json({ error: { status: 403, message: 'Forbidden' } }, 403),
    'GET /v1/artists/c': () => json({ images: [] }),
    'PUT /v1/me/player/play': () => new Response(null, { status: 204 }),
    'GET /v1/me/player': () => json({ is_playing: true, device: { ...mac, is_active: true }, item: { id: 't', name: 'Song' } })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  const { artists } = await worker.request('artists.recent')
  assert.deepEqual(
    artists.map((artist) => [artist.name, artist.imageUrl]),
    [
      ['Sam Fender', 'https://i.scdn.co/image/photo-a'],
      // No photo from Spotify: the cover of their song stays.
      ['Noah Kahan', 'https://i.scdn.co/image/cover-b'],
      ['M83', 'https://i.scdn.co/image/cover-c']
    ]
  )
  await worker.request('artists.play', { uri: 'spotify:artist:b' })
  const play = calls.find((call) => call.method === 'PUT' && call.url.endsWith('/me/player/play'))
  assert.deepEqual(JSON.parse(play?.body ?? '{}'), { context_uri: 'spotify:artist:b' })
  await assert.rejects(worker.request('artists.play', { uri: 'spotify:track:x' }))
  await worker.deactivate()
})

test('artists.recent asks to reconnect when the login lacks the permission', async () => {
  stubSpotify({
    'GET /v1/me/player/recently-played': () => json({ error: { status: 403, message: 'Insufficient client scope' } }, 403)
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('artists.recent'), { artists: [], needsReconnect: true })
  await worker.deactivate()
})

test('artists.recent starts with the artist playing now, before Spotify lists the song', async () => {
  stubSpotify({
    'GET /v1/me/player': () =>
      json({
        is_playing: true,
        device: { ...mac, is_active: true },
        item: { id: 't', name: 'New Song', artists: [{ id: 'z', name: 'New Artist' }], album: { images: [] } }
      }),
    'GET /v1/me/player/recently-played': () =>
      json({ items: [{ track: { artists: [{ id: 'a', name: 'Sam Fender' }] } }, { track: { artists: [{ id: 'z', name: 'New Artist' }] } }] }),
    'GET /v1/artists/z': () => json({ images: [{ url: 'https://i.scdn.co/image/photo-z', width: 300 }] }),
    'GET /v1/artists/a': () => json({ images: [] })
  })
  const host = mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn })
  const worker = await mountWorker(main, { host })
  await worker.request('player.state')
  const { artists } = await worker.request('artists.recent')
  assert.deepEqual(
    artists.map((artist) => [artist.name, artist.imageUrl]),
    [['New Artist', 'https://i.scdn.co/image/photo-z'], ['Sam Fender', null]]
  )
  await worker.deactivate()
})

test('player.volume sets the level of the device playing and shows it before Spotify does', async () => {
  // Spotify keeps answering the old level for a moment after a change.
  const playing = { ...mac, is_active: true, volume_percent: 40, supports_volume: true }
  const calls = stubSpotify({
    'GET /v1/me/player': () => json({ is_playing: true, device: playing, item: { id: 't', name: 'Song' } }),
    'PUT /v1/me/player/volume': () => new Response(null, { status: 204 })
  })
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn }) })
  assert.equal((await worker.request('player.state')).device?.volume, 40)

  const after = await worker.request('player.volume', { percent: 65 })
  const put = calls.find((call) => call.method === 'PUT')
  assert.equal(new URL(put?.url ?? '').searchParams.get('volume_percent'), '65')
  assert.equal(after.device?.volume, 65)
  assert.equal((await worker.request('player.state')).device?.volume, 65)
  await worker.deactivate()
})

test('spotify_volume turns the volume up and down in steps, between 0 and 100', async () => {
  const playing = { ...mac, is_active: true, volume_percent: 95, supports_volume: true }
  const calls = stubSpotify({
    'GET /v1/me/player': () => json({ is_playing: true, device: playing, item: { id: 't', name: 'Song' } }),
    'PUT /v1/me/player/volume': () => new Response(null, { status: 204 })
  })
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn }) })
  await listening()
  const volume = async (args: Record<string, number>) =>
    (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'spotify_volume', arguments: args } }))
      .body.result
  const sent = () =>
    calls.filter((call) => call.method === 'PUT').map((call) => new URL(call.url).searchParams.get('volume_percent'))

  assert.match((await volume({})).content[0].text, /^Volume 95% on AirPods Pro \(this Mac\)\.$/)
  assert.match((await volume({ change: 10 })).content[0].text, /^Volume 100% /)
  // The second step starts from the level just set, not from the one Spotify still reports.
  assert.match((await volume({ change: -10 })).content[0].text, /^Volume 90% /)
  assert.match((await volume({ change: -10 })).content[0].text, /^Volume 80% /)
  assert.match((await volume({ percent: 30 })).content[0].text, /^Volume 30% /)
  assert.deepEqual(sent(), ['100', '90', '80', '30'])
  await worker.deactivate()
})

test('spotify_volume says so when the device does not let Spotify change its volume', async () => {
  const tv = { id: 'v', name: 'Bedroom TV', type: 'TV', is_active: true, volume_percent: 100, supports_volume: false }
  const calls = stubSpotify({
    'GET /v1/me/player': () => json({ is_playing: true, device: tv, item: { id: 't', name: 'Song' } })
  })
  const worker = await mountWorker(main, { host: mockHost({ settings: { clientId: CLIENT }, secrets: loggedIn }) })
  await listening()
  assert.equal((await worker.request('player.state')).device?.volume, null)
  const answer = await rpc({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'spotify_volume', arguments: { change: 10 } }
  })
  assert.equal(answer.body.result.isError, true)
  assert.match(answer.body.result.content[0].text, /cannot change the volume of Bedroom TV/)
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 0)
  await worker.deactivate()
})
