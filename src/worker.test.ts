// Runs src/worker.ts's activate(orca) over a mock host, with Spotify's HTTP API stubbed.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const CLIENT = '0123456789abcdef0123456789abcdef'
const MAC_NAME = 'Alex’s MacBook Pro'

// Never run scutil or launch Spotify from tests.
let started: string[] = []
main.system.macNames = async () => [MAC_NAME]
main.system.startPlayer = async () => {
  started.push('start')
  return 'none'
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
  assert.deepEqual(before.device, { name: 'iPhone', type: 'Smartphone', isThisMac: false })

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
