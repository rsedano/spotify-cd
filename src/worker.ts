// The plugin's worker: Spotify login (PKCE through a loopback callback), playback state and
// controls. Orca starts it on the panel's first plugin.request; a save restarts it, so tokens
// live in orca.secrets and the Client ID in orca.settings.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  ACCOUNTS,
  API,
  buildAuthorizeUrl,
  clampVolume,
  createPkce,
  describeError,
  deviceVolume,
  findThisMac,
  isClientId,
  isSpotifyImageUrl,
  mapPlayback,
  pickImage,
  normalizeName,
  redirectUriFor,
  type SpotifyDevice,
  type SpotifyImage,
  type SpotifyPlayback
} from './spotify'
import { AudioMeter, startHelper } from './audio'
import { findLyrics } from './lyrics'
import { startWindowServer, type WindowHandler, type WindowServer } from './window'
import { runOutputHelper, sortOutputs } from './outputs'
import { startMcpServer, type McpTool } from './mcp'

const REFRESH = 'refreshToken'
const ACCESS = 'accessToken'
const EXPIRES = 'accessExpiresAt'
const WINDOW_KEY = 'windowKey'
const LOGIN_WINDOW_MS = 5 * 60_000
const ART_LIMIT = 700_000
const DEVICE_WAIT_MS = 15_000
const OUTPUT_READ_MS = 2000
// Spotify reports a new volume a moment after it is set; until then the one just set is shown.
const VOLUME_SETTLE_MS = 4000
const RECENT_ARTISTS = 8
const RECENT_MS = 15_000
/** The device id that stands for this Mac before Spotify is open there. */
const THIS_MAC = 'this-mac'
const SOUND_SETTINGS = 'x-apple.systempreferences:com.apple.Sound-Settings.extension'
const BLUETOOTH_SETTINGS = 'x-apple.systempreferences:com.apple.BluetoothSettings'
const WEB_PLAYER = 'https://open.spotify.com'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const run = (file: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(file, args, { timeout: 5000 }, (error, stdout) => resolve(error ? '' : stdout.trim()))
  )

/** What the worker asks of the Mac itself; tests replace it so nothing is launched. */
export const system = {
  /** Must match `contributes.mcpServers[0].url` in orca-plugin.json. */
  mcpPort: 39417,
  /** The names Spotify may give this Mac's device. */
  async macNames(): Promise<string[]> {
    const names = [hostname()]
    if (process.platform === 'darwin') {
      names.push(await run('scutil', ['--get', 'ComputerName']))
      names.push(await run('scutil', ['--get', 'LocalHostName']))
    }
    return names.filter(Boolean)
  },
  /**
   * The Spotify app's own position on this Mac, read with AppleScript: exact, unlike the Web API's.
   * Never starts Spotify; null when it is not running, on other systems, or if macOS refuses.
   */
  async readLocalPlayer(): Promise<{ uri: string; positionMs: number; playing: boolean; sampledAt: number } | null> {
    if (process.platform !== 'darwin') return null
    const script =
      'if application "Spotify" is running then tell application "Spotify" to return ' +
      '((round ((player position) * 1000)) as string) & "|" & (id of current track) & "|" & ((player state) as string)'
    const output = await run('osascript', ['-e', script])
    // The position is read at the end of the call, after osascript has started.
    const sampledAt = Date.now() - 10
    const [ms, uri, state] = output.split('|')
    const positionMs = Number(ms)
    if (!uri || !Number.isFinite(positionMs)) return null
    return { uri, positionMs, playing: state === 'playing', sampledAt }
  },
  /** Where the turntable's own window is served; another free port when this one is taken. */
  windowPort: 39418,
  /**
   * Opens the turntable's window: a Chrome-family browser's app window in full screen, with its
   * own profile so it opens even while that browser runs; else the default browser.
   */
  async openWindow(url: string): Promise<'app' | 'browser'> {
    const browsers = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium', 'Vivaldi']
    const app = browsers.find((name) =>
      [join('/Applications', `${name}.app`), join(homedir(), 'Applications', `${name}.app`)].some((path) => existsSync(path))
    )
    if (process.platform === 'darwin' && app) {
      const profile = join(homedir(), 'Library', 'Application Support', 'cd-player-for-spotify', 'window')
      await run('open', [
        '-na', app, '--args', `--app=${url}`, '--start-fullscreen', `--user-data-dir=${profile}`,
        '--no-first-run', '--no-default-browser-check'
      ])
      return 'app'
    }
    await run('open', [url])
    return 'browser'
  },
  /** Runs a command of the helper that lists and switches this Mac's sound outputs. */
  macOutputs: runOutputHelper,
  /** Opens a System Settings pane. */
  async openSettings(url: string): Promise<void> {
    await run('open', [url])
  },
  /** Builds (once) and starts the helper that measures the Spotify app's sound. */
  startAudioHelper: startHelper,
  /** Starts the Spotify app, or Spotify's web player when the app is not installed. */
  async startPlayer(): Promise<'app' | 'web' | 'none'> {
    if (process.platform !== 'darwin') return 'none'
    const installed = ['/Applications/Spotify.app', join(homedir(), 'Applications/Spotify.app')]
    if (installed.some((path) => existsSync(path))) {
      await run('open', ['-g', '-a', 'Spotify'])
      return 'app'
    }
    await run('open', [WEB_PLAYER])
    return 'web'
  }
}

type Fail = Error & { code: string }
const fail = (code: string, message: string): Fail => Object.assign(new Error(message), { code })

type PendingLogin = {
  server: Server
  timer: ReturnType<typeof setTimeout>
}

/** The login callback server, closed when Orca stops the worker. */
let openServer: Server | null = null
/** The MCP server agents call, and the timer that keeps the status bar current. */
let mcpServer: Server | null = null
let statusTimer: ReturnType<typeof setInterval> | null = null
let meter: AudioMeter | null = null
let meterTimer: ReturnType<typeof setInterval> | null = null
let windowServer: WindowServer | null = null

export function deactivate(): void {
  meter?.stop()
  meter = null
  if (meterTimer) clearInterval(meterTimer)
  meterTimer = null
  for (const server of [openServer, mcpServer]) {
    server?.close()
    server?.closeAllConnections()
  }
  openServer = null
  mcpServer = null
  if (statusTimer) clearInterval(statusTimer)
  statusTimer = null
  windowServer?.close()
  windowServer = null
}

const STATUS_ID = 'now-playing'
const STATUS_POLL_MS = 15_000

type SearchKind = 'track' | 'album' | 'artist' | 'playlist'
type SearchHit = { uri: string; name: string; by: string; kind: SearchKind }

export default function activate(orca: OrcaWorkerApi): void {
  // Every panel request and event also reaches the turntable's own window (src/window.ts).
  const handlers = new Map<string, WindowHandler>()
  const handle = ((name: string, handler: WindowHandler) => {
    handlers.set(name, handler)
    return (orca.panels.handle as unknown as (name: string, handler: WindowHandler) => unknown)(name, handler)
  }) as unknown as typeof orca.panels.handle
  const post = ((event: string, payload: unknown) => {
    windowServer?.broadcast(event, payload)
    return (orca.panels.post as unknown as (event: string, payload: unknown) => unknown)(event, payload)
  }) as unknown as typeof orca.panels.post
  // What the window asks of Orca itself, which a panel gets from Orca directly.
  const WINDOW_SETTINGS = new Set(['showLyrics', 'showWave'])
  handlers.set('web.storage.get', (async ({ key }: { key: string }) =>
    key === 'lyricsOffsets' ? orca.storage.get(key) : null) as WindowHandler)
  handlers.set('web.storage.set', (async ({ key, value }: { key: string; value: unknown }) => {
    if (key !== 'lyricsOffsets') throw new Error('Not allowed.')
    await orca.storage.set(key, value as never)
    return null
  }) as WindowHandler)
  handlers.set('web.settings.get', (async ({ key }: { key: string }) =>
    WINDOW_SETTINGS.has(key) ? orca.settings.get(key) : null) as WindowHandler)
  handlers.set('web.settings.set', (async ({ key, value }: { key: string; value: unknown }) => {
    if (!WINDOW_SETTINGS.has(key) || typeof value !== 'boolean') throw new Error('Not allowed.')
    await orca.settings.set(key, value)
    return null
  }) as WindowHandler)

  let pending: PendingLogin | null = null
  let lastMessage: string | null = null
  let retryAfter = 0
  const art = new Map<string, string>()
  const lyrics = new Map<string, SongLyrics>()
  let macNames: Promise<string[]> | null = null
  let macId: string | null = null

  async function config(): Promise<{ clientId: string; port: number; redirectUri: string }> {
    const clientId = String((await orca.settings.get('clientId')) ?? '').trim()
    const rawPort = Number(await orca.settings.get('port'))
    const port = Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 8888
    return { clientId, port, redirectUri: redirectUriFor(port) }
  }

  async function saveTokens(body: Record<string, unknown>): Promise<string> {
    const access = String(body.access_token ?? '')
    if (!access) throw fail('auth_failed', 'Spotify sent no access token.')
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 3600
    await orca.secrets.set(ACCESS, access)
    await orca.secrets.set(EXPIRES, String(Date.now() + (expiresIn - 60) * 1000))
    // Spotify rotates refresh tokens for PKCE apps: keep the newest one.
    if (typeof body.refresh_token === 'string') await orca.secrets.set(REFRESH, body.refresh_token)
    return access
  }

  async function tokenRequest(params: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params)
    })
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
    if (!response.ok) {
      const reason = String(body.error_description ?? body.error ?? response.status)
      throw fail(body.error === 'invalid_grant' ? 'logged_out' : 'auth_failed', reason)
    }
    return body
  }

  async function forget(): Promise<void> {
    await Promise.all([REFRESH, ACCESS, EXPIRES].map((key) => orca.secrets.delete(key)))
  }

  /** A valid access token, refreshed when it expires; null when not logged in. */
  async function accessToken(force = false): Promise<string | null> {
    const refresh = await orca.secrets.get(REFRESH)
    if (!refresh) return null
    const access = await orca.secrets.get(ACCESS)
    const expiresAt = Number(await orca.secrets.get(EXPIRES))
    if (!force && access && Date.now() < expiresAt) return access
    const { clientId } = await config()
    try {
      const body = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: clientId
      })
      return await saveTokens(body)
    } catch (error) {
      if ((error as Fail).code === 'logged_out') {
        await forget()
        lastMessage = 'Spotify ended the session. Connect again.'
        return null
      }
      throw error
    }
  }

  /** Calls the Web API, refreshing the token once on 401. */
  async function api(method: string, path: string, body?: unknown): Promise<Response> {
    if (Date.now() < retryAfter) throw fail('rate_limited', describeError(429, ''))
    let token = await accessToken()
    if (!token) throw fail('logged_out', 'Not connected to Spotify.')
    let response = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    if (response.status === 401) {
      token = await accessToken(true)
      if (!token) throw fail('logged_out', 'Not connected to Spotify.')
      response = await fetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
    }
    if (response.status === 429) {
      retryAfter = Date.now() + Number(response.headers.get('Retry-After') ?? 5) * 1000
    }
    return response
  }

  async function apiError(response: Response): Promise<string> {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { reason?: string; message?: string }
    }
    return describeError(response.status, body.error?.reason ?? body.error?.message ?? '')
  }

  function names(): Promise<string[]> {
    macNames ??= system.macNames()
    return macNames
  }

  async function describeDevice(device: SpotifyDevice | undefined): Promise<PlayerDevice | null> {
    if (!device?.name) return null
    const own = new Set((await names()).map(normalizeName))
    const isThisMac =
      (!!macId && device.id === macId) ||
      (device.type === 'Computer' && own.has(normalizeName(device.name)))
    const reported = deviceVolume(device)
    const volume =
      reported !== null && volumeSet && Date.now() - volumeSet.at < VOLUME_SETTLE_MS ? volumeSet.percent : reported
    if (!isThisMac) return { name: device.name, type: device.type ?? '', isThisMac, volume }
    // Never hold the state up for long: the helper may still be building the first time.
    if (Date.now() - outputReadAt > OUTPUT_READ_MS) await Promise.race([readMacOutput(), sleep(400)])
    return { name: device.name, type: device.type ?? '', isThisMac, output: macOutput, volume }
  }

  // The volume set last and when, shown until Spotify reports it.
  let volumeSet: { percent: number; at: number } | null = null

  /** Sets the active device's volume to a level, or moves it up or down by `change` points. */
  async function setVolume(target: { percent: number } | { change: number }): Promise<PlayerState> {
    const now = await state()
    if (now.connection !== 'connected' || now.message) return now
    if (!now.device) return { ...now, message: 'No active device. Start playing something in the Spotify app first.' }
    const from = now.device.volume
    if (from === null) return { ...now, message: `Spotify cannot change the volume of ${where(now.device)}.` }
    const wanted = 'percent' in target ? target.percent : from + target.change
    if (!Number.isFinite(wanted)) throw fail('invalid_params', 'Volume is a number from 0 to 100.')
    const percent = clampVolume(wanted)
    if (percent === from) return now
    try {
      const response = await api('PUT', `/me/player/volume?volume_percent=${percent}`)
      if (!response.ok) return { ...now, message: await apiError(response) }
    } catch (error) {
      return { ...now, message: (error as Error).message }
    }
    volumeSet = { percent, at: Date.now() }
    return { ...now, device: { ...now.device, volume: percent } }
  }

  // The sound output this Mac plays through now, read with the output helper and kept for a moment.
  let macOutput: { name: string; kind: MacOutput['kind'] } | null = null
  let outputReadAt = 0
  let outputReading: Promise<void> | null = null
  function readMacOutput(): Promise<void> {
    outputReading ??= system
      .macOutputs(['current'])
      .then(
        (found) => {
          const [output] = Array.isArray(found) ? (found as MacOutput[]) : []
          macOutput = output?.name ? { name: output.name, kind: output.kind } : null
        },
        () => {
          macOutput = null
        }
      )
      .finally(() => {
        outputReadAt = Date.now()
        outputReading = null
      })
    return outputReading
  }

  /** Where the music plays, in words: a device, this Mac, or this Mac's output such as AirPods. */
  function where(device: PlayerDevice): string {
    if (!device.isThisMac) return device.name
    return device.output && device.output.kind !== 'builtin' ? `${device.output.name} (this Mac)` : 'this Mac'
  }

  async function findMac(): Promise<SpotifyDevice | null> {
    const response = await api('GET', '/me/player/devices')
    if (!response.ok) return null
    const { devices } = (await response.json()) as { devices?: SpotifyDevice[] }
    const device = findThisMac(devices ?? [], await names())
    macId = device?.id ?? macId
    return device
  }

  /** This Mac's Spotify device, starting the Spotify app (or web player) when it is missing. */
  async function ensureMac(): Promise<SpotifyDevice> {
    let device = await findMac()
    if (device) return device
    const started = await system.startPlayer()
    if (started === 'none') throw fail('no_device', 'Open Spotify on this Mac, then try again.')
    const until = Date.now() + DEVICE_WAIT_MS
    while (!device && Date.now() < until) {
      await sleep(1000)
      device = await findMac()
    }
    if (device) return device
    throw fail(
      'no_device',
      started === 'app'
        ? 'The Spotify app on this Mac is still starting. Try again in a moment.'
        : 'Log in to the Spotify web player that opened in your browser, then try again. The Spotify app for Mac works best.'
    )
  }

  /** Moves playback to this Mac, starting Spotify there first when it is not running. */
  async function toMac(): Promise<PlayerState> {
    let message: string | null = null
    try {
      const device = await ensureMac()
      const response = await api('PUT', '/me/player', { device_ids: [device.id], play: true })
      if (!response.ok) message = await apiError(response)
    } catch (error) {
      message = (error as Error).message
    }
    // Spotify takes a moment to report the new device.
    if (!message) await sleep(700)
    const next = await state()
    return message ? { ...next, message } : next
  }

  /** Every device Spotify can play on, this Mac first. When Spotify is not open on this Mac, a
   *  stand-in for it is listed, which starts the Spotify app when chosen. */
  async function listDevices(): Promise<DeviceChoice[]> {
    const response = await api('GET', '/me/player/devices')
    if (!response.ok) throw fail('devices_failed', await apiError(response))
    const { devices = [] } = (await response.json()) as { devices?: SpotifyDevice[] }
    const mac = findThisMac(devices, await names())
    if (mac?.id) macId = mac.id
    const choices: DeviceChoice[] = devices
      .filter((device) => device.id && !device.is_restricted)
      .map((device) => ({
        id: device.id as string,
        name: device.name || 'Unknown device',
        type: device.type ?? '',
        active: !!device.is_active,
        isThisMac: device.id === mac?.id
      }))
    if (!choices.some((choice) => choice.isThisMac)) {
      choices.push({ id: THIS_MAC, name: 'This Mac', type: 'Computer', active: false, isThisMac: true })
    }
    return choices.sort((a, b) => Number(b.isThisMac) - Number(a.isThisMac))
  }

  /** The items a person named: those with exactly that name, else those containing it. */
  function byName<T extends { name: string }>(items: T[], wanted: string): T[] {
    const name = normalizeName(wanted)
    const exact = items.filter((item) => normalizeName(item.name) === name)
    return exact.length > 0 ? exact : items.filter((item) => normalizeName(item.name).includes(name))
  }

  /** This Mac's sound outputs; none on other systems. Bluetooth and AirPlay are best effort. */
  async function listOutputs(): Promise<MacOutput[]> {
    let now: MacOutput[]
    try {
      now = (await system.macOutputs(['list'])) as MacOutput[]
    } catch (error) {
      if ((error as Fail).code === 'unsupported') return []
      throw error
    }
    const [paired, airplay] = await Promise.all(
      ['bluetooth', 'airplay'].map((command) =>
        system.macOutputs([command]).then(
          (found) => found as MacOutput[],
          (error) => {
            orca.log(`Listing ${command} outputs failed: ${(error as Error).message}`)
            return []
          }
        )
      )
    )
    return sortOutputs([...now, ...paired, ...airplay])
  }

  /** Plays Spotify on this Mac through one sound output. macOS lets only its own Sound settings
   *  switch to AirPlay, so for AirPlay this opens them and says what to choose there. */
  async function selectOutput(id: string, name: string): Promise<PlayerState> {
    let note: string | null = null
    try {
      if (id.startsWith('ap:')) {
        await system.openSettings(SOUND_SETTINGS)
        note = `Choose ${name} under Output in Sound settings to finish.`
      } else {
        await system.macOutputs(['select', id])
        await outputReading
        await readMacOutput()
      }
    } catch (error) {
      return { ...(await state()), message: (error as Error).message }
    }
    const now = await state()
    const next = now.connection === 'connected' && !now.device?.isThisMac ? await toMac() : now
    return note && !next.message ? { ...next, message: note } : next
  }

  /** Moves playback to one device and keeps it playing. */
  async function transfer(deviceId: string): Promise<PlayerState> {
    if (deviceId === THIS_MAC || (!!macId && deviceId === macId)) return toMac()
    const response = await api('PUT', '/me/player', { device_ids: [deviceId], play: true })
    const message = response.ok ? null : await apiError(response)
    // Spotify takes a moment to report the new device.
    if (!message) await sleep(700)
    const next = await state()
    return message ? { ...next, message } : next
  }

  let lastStatus = ''
  /** Shows the song in Orca's status bar; pressing it plays or pauses. */
  function showStatus(next: PlayerState): void {
    const track = next.connection === 'connected' ? next.track : null
    const text = track ? `${track.name} · ${track.artists}`.slice(0, 48) : 'Spotify'
    const tooltip = track
      ? `${next.playing ? 'Playing' : 'Paused'}${next.device ? ` on ${where(next.device)}` : ''}. Click to ${next.playing ? 'pause' : 'play'}.`
      : 'Turntable for Spotify: nothing playing'
    const icon = next.playing ? 'pause' : 'play'
    const key = `${text}|${tooltip}|${icon}`
    if (key === lastStatus) return
    lastStatus = key
    orca.host.call('statusBar.update', { id: STATUS_ID, text, tooltip, icon }).catch(() => {})
  }

  // The song read last, so the recent artists can start with the one playing now.
  let lastTrack: SpotifyTrack | null = null
  async function state(): Promise<PlayerState> {
    const next = await readState()
    if (next.connection === 'connected' && !next.message) lastTrack = next.track
    showStatus(next)
    return next
  }

  async function readState(): Promise<PlayerState> {
    const { clientId, redirectUri } = await config()
    const base: PlayerState = {
      connection: 'connected',
      redirectUri,
      playing: false,
      track: null,
      progressMs: 0,
      sampledAt: Date.now(),
      device: null,
      message: null
    }
    if (!isClientId(clientId)) return { ...base, connection: 'needs-client-id' }
    if (!(await orca.secrets.get(REFRESH))) {
      return { ...base, connection: 'disconnected', message: lastMessage }
    }
    try {
      const asked = Date.now()
      const response = await api('GET', '/me/player?additional_types=episode')
      // Spotify measured the position somewhere in the round trip: take its middle.
      const sampledAt = Math.round((asked + Date.now()) / 2)
      if (response.status === 204) return base
      if (!response.ok) return { ...base, message: await apiError(response) }
      const playback = (await response.json()) as SpotifyPlayback & { device?: SpotifyDevice }
      lastMessage = null
      return {
        ...base,
        ...mapPlayback(playback),
        sampledAt,
        device: await describeDevice(playback.device)
      }
    } catch (error) {
      if ((error as Fail).code === 'logged_out') {
        return { ...base, connection: 'disconnected', message: lastMessage }
      }
      return { ...base, message: (error as Error).message }
    }
  }

  function stopLogin(): void {
    if (!pending) return
    clearTimeout(pending.timer)
    pending.server.close()
    pending = null
    openServer = null
  }

  async function finishLogin(
    url: URL,
    expected: { state: string; verifier: string; clientId: string; redirectUri: string }
  ): Promise<string> {
    const error = url.searchParams.get('error')
    if (error) throw fail('auth_failed', error === 'access_denied' ? 'Login was cancelled.' : error)
    if (url.searchParams.get('state') !== expected.state) {
      throw fail('auth_failed', 'The login answer did not match. Try again.')
    }
    const code = url.searchParams.get('code')
    if (!code) throw fail('auth_failed', 'Spotify sent no login code.')
    await saveTokens(
      await tokenRequest({
        grant_type: 'authorization_code',
        code,
        redirect_uri: expected.redirectUri,
        client_id: expected.clientId,
        code_verifier: expected.verifier
      })
    )
    return 'Connected to Spotify. You can close this tab and go back to Orca.'
  }

  async function startLogin(clientIdInput?: string): Promise<{ url: string }> {
    if (clientIdInput !== undefined) {
      const trimmed = clientIdInput.trim()
      if (!isClientId(trimmed)) {
        throw fail('invalid_client_id', 'A Client ID is 32 letters and digits from 0-9 and a-f.')
      }
      await orca.settings.set('clientId', trimmed)
    }
    const { clientId, port, redirectUri } = await config()
    if (!isClientId(clientId)) throw fail('invalid_client_id', 'Set your Spotify Client ID first.')

    stopLogin()
    const pkce = createPkce()
    const expected = { ...pkce, clientId, redirectUri }
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', redirectUri)
      if (url.pathname !== '/callback') {
        response.writeHead(404).end()
        return
      }
      finishLogin(url, expected).then(
        (text) => {
          lastMessage = null
          respond(response, text)
          stopLogin()
          void state().then((next) => post('player.changed', next))
        },
        (error: Error) => {
          lastMessage = error.message
          respond(response, `Spotify login failed: ${error.message}`)
          stopLogin()
          void state().then((next) => post('player.changed', next))
        }
      )
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) =>
        reject(
          error.code === 'EADDRINUSE'
            ? fail('port_in_use', `Port ${port} is busy. Pick another in the plugin's settings.`)
            : error
        )
      )
      server.listen(port, '127.0.0.1', () => resolve())
    })
    pending = { server, timer: setTimeout(stopLogin, LOGIN_WINDOW_MS) }
    openServer = server
    orca.log(`waiting for the Spotify callback on ${redirectUri}`)
    return { url: buildAuthorizeUrl({ clientId, redirectUri, ...pkce }) }
  }

  handle('player.state', () => state())

  handle('player.control', ({ action }) => control(action))

  handle('player.volume', ({ percent }) => setVolume({ percent: Number(percent) }))

  async function control(action: PlayerAction): Promise<PlayerState> {
    const route = {
      play: ['PUT', '/me/player/play'],
      pause: ['PUT', '/me/player/pause'],
      next: ['POST', '/me/player/next'],
      previous: ['POST', '/me/player/previous']
    }[action]
    if (!route) throw fail('invalid_action', `Unknown control: ${action}`)
    let message: string | null = null
    try {
      const response = await api(route[0], route[1])
      // Nothing is playing anywhere: start on this Mac rather than failing.
      if (response.status === 404 && action === 'play') return toMac()
      if (!response.ok) message = await apiError(response)
    } catch (error) {
      message = (error as Error).message
    }
    // Spotify takes a moment to report a skipped track.
    if (!message && (action === 'next' || action === 'previous')) {
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    const next = await state()
    if (message) return { ...next, message }
    if (action === 'play' || action === 'pause') return { ...next, playing: action === 'play' }
    return next
  }

  /** The last artists played, newest first, for the shelf at the bottom of the panel: the artist
   *  playing now, then Spotify's history, which only lists songs once they have played. */
  async function recentArtists(): Promise<{ artists: RecentArtist[]; needsReconnect?: boolean }> {
    const history = await playedArtists()
    if (history.needsReconnect) return history
    const main = lastTrack?.mainArtist
    const now: RecentArtist | null =
      main && lastTrack
        ? { id: main.id, name: main.name, uri: `spotify:artist:${main.id}`, imageUrl: lastTrack.artUrl }
        : null
    const artists = (now ? [now, ...history.artists.filter((artist) => artist.id !== now.id)] : history.artists)
      .slice(0, RECENT_ARTISTS)
      .map((artist) => ({ ...artist }))
    // The artists' own photos when Spotify gives them; otherwise the cover stays.
    const photos = await Promise.all(artists.map((artist) => artistPhoto(artist.id)))
    photos.forEach((photo, index) => {
      if (photo) artists[index].imageUrl = photo
    })
    return { artists }
  }

  const photos = new Map<string, Promise<string | null>>()
  function artistPhoto(id: string): Promise<string | null> {
    let photo = photos.get(id)
    if (!photo) {
      photo = api('GET', `/artists/${encodeURIComponent(id)}`)
        .then((found) => (found.ok ? (found.json() as Promise<{ images?: SpotifyImage[] }>) : null))
        .then((found) => pickImage(found?.images))
        .catch(() => null)
      photos.set(id, photo)
    }
    return photo
  }

  // Spotify's listening history, read at most every few seconds.
  let recent: { at: number; answer: { artists: RecentArtist[]; needsReconnect?: boolean } } | null = null
  async function playedArtists(): Promise<{ artists: RecentArtist[]; needsReconnect?: boolean }> {
    if (recent && Date.now() - recent.at < RECENT_MS) return recent.answer
    const response = await api('GET', '/me/player/recently-played?limit=50')
    // Logins from before version 2.0 did not ask to read what was played.
    if (response.status === 401 || response.status === 403) return { artists: [], needsReconnect: true }
    if (!response.ok) throw fail('recent_failed', await apiError(response))
    type Played = { track?: { artists?: { id?: string; name?: string; uri?: string }[]; album?: { images?: SpotifyImage[] } } }
    const { items = [] } = (await response.json()) as { items?: Played[] }
    const artists: RecentArtist[] = []
    for (const { track } of items) {
      const artist = track?.artists?.[0]
      if (!artist?.id || !artist.name || artists.some((known) => known.id === artist.id)) continue
      artists.push({
        id: artist.id,
        name: artist.name,
        uri: artist.uri ?? `spotify:artist:${artist.id}`,
        imageUrl: pickImage(track?.album?.images)
      })
      // One more than shown, in case the artist playing now is among them.
      if (artists.length === RECENT_ARTISTS + 1) break
    }
    recent = { at: Date.now(), answer: { artists } }
    return recent.answer
  }

  /** Plays an artist on the device that is active, or on this Mac when none is. */
  async function playArtist(uri: string): Promise<PlayerState> {
    if (!/^spotify:artist:[A-Za-z0-9]+$/.test(uri)) throw fail('invalid_params', 'Unknown artist.')
    let message: string | null = null
    try {
      let response = await api('PUT', '/me/player/play', { context_uri: uri })
      if (response.status === 404) {
        const device = await ensureMac()
        response = await api('PUT', `/me/player/play?device_id=${encodeURIComponent(device.id ?? '')}`, { context_uri: uri })
      }
      if (!response.ok) message = await apiError(response)
    } catch (error) {
      message = (error as Error).message
    }
    // Spotify takes a moment to report the new song.
    if (!message) await sleep(700)
    const next = await state()
    return message ? { ...next, message } : next
  }

  /** Opens the turntable in its own full screen window, starting its server the first time. */
  async function openWindow(): Promise<{ opened: 'app' | 'browser' }> {
    if (!windowServer) {
      // One key per install, so a window left open keeps working after Orca restarts.
      let key = await orca.secrets.get(WINDOW_KEY)
      if (!key) {
        key = randomBytes(24).toString('base64url')
        await orca.secrets.set(WINDOW_KEY, key)
      }
      windowServer = await startWindowServer({ port: system.windowPort, key, handlers, log: (line) => orca.log(line) })
    }
    return { opened: await system.openWindow(windowServer.url) }
  }

  handle('window.open', () => openWindow())

  handle('artists.recent', () => recentArtists())

  handle('artists.play', ({ uri }) => playArtist(String(uri ?? '')))

  handle('player.toMac', () => toMac())

  handle('player.devices', () => listDevices())

  handle('player.transfer', ({ deviceId }) => transfer(String(deviceId ?? '')))

  handle('output.list', () => listOutputs())

  handle('output.select', ({ id, name }) => selectOutput(String(id ?? ''), String(name ?? '')))

  handle('output.bluetoothSettings', async () => {
    await system.openSettings(BLUETOOTH_SETTINGS)
    return { opened: true }
  })

  handle('art.get', async ({ url }) => {
    if (!isSpotifyImageUrl(url)) throw fail('invalid_url', 'Not a Spotify image.')
    const cached = art.get(url)
    if (cached) return { dataUrl: cached }
    const response = await fetch(url)
    if (!response.ok) throw fail('art_failed', `Image answered ${response.status}.`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > ART_LIMIT) throw fail('art_failed', 'Image is too large.')
    const type = response.headers.get('Content-Type')?.split(';')[0] || 'image/jpeg'
    const dataUrl = `data:${type};base64,${bytes.toString('base64')}`
    art.set(url, dataUrl)
    if (art.size > 20) art.delete(art.keys().next().value as string)
    return { dataUrl }
  })

  meter = new AudioMeter({
    start: () => system.startAudioHelper(),
    post: (event, payload) => post(event, payload),
    log: (message) => orca.log(message)
  })
  const audio = meter
  meterTimer = setInterval(() => audio.tick(), 2000)
  handle('audio.start', () => audio.ask())

  handle('player.position', async () => {
    const local = await system.readLocalPlayer().catch(() => null)
    if (!local) return null
    const id = local.uri.startsWith('spotify:') ? (local.uri.split(':').pop() ?? '') : ''
    return { trackId: id, positionMs: local.positionMs, playing: local.playing, sampledAt: local.sampledAt }
  })

  handle('lyrics.get', async (song): Promise<SongLyrics> => {
    if (!song.id || !song.name) return { kind: 'none' }
    const cached = lyrics.get(song.id)
    if (cached) return cached
    const found = await findLyrics(
      {
        name: song.name,
        // LRCLIB matches the main artist best.
        artist: song.artists.split(', ')[0] ?? song.artists,
        album: song.album,
        durationMs: song.durationMs
      },
      fetch
    ).catch((error: Error) => {
      throw fail('lyrics_failed', `Lyrics are not available right now (${error.message}).`)
    })
    lyrics.set(song.id, found)
    if (lyrics.size > 50) lyrics.delete(lyrics.keys().next().value as string)
    return found
  })

  handle('auth.start', (input) => startLogin(input?.clientId))

  handle('auth.disconnect', async () => {
    stopLogin()
    await forget()
    lastMessage = null
    return state()
  })

  // ---- Agents: search and play from a prompt, through the MCP server Orca offers them ----

  async function requireLogin(): Promise<void> {
    const current = await readState()
    if (current.connection !== 'connected') {
      throw fail('logged_out', 'Spotify is not connected. Open the Turntable panel in Orca and connect first.')
    }
  }

  async function search(query: string, kind: SearchKind, limit: number): Promise<SearchHit[]> {
    const params = new URLSearchParams({ q: query, type: kind, limit: String(limit) })
    const response = await api('GET', `/search?${params.toString()}`)
    if (!response.ok) throw fail('search_failed', await apiError(response))
    const body = (await response.json()) as Record<
      string,
      { items?: (Record<string, unknown> | null)[] } | undefined
    >
    const names = (list: unknown) =>
      Array.isArray(list)
        ? list.map((item) => String((item as { name?: unknown }).name ?? '')).filter(Boolean).join(', ')
        : ''
    return (body[`${kind}s`]?.items ?? [])
      .filter((item): item is Record<string, unknown> => !!item && typeof item.uri === 'string')
      .map((item) => ({
        uri: item.uri as string,
        name: String(item.name ?? ''),
        kind,
        by:
          kind === 'playlist'
            ? String((item.owner as { display_name?: unknown } | undefined)?.display_name ?? '')
            : kind === 'artist'
              ? ''
              : names(item.artists)
      }))
  }

  const describeHit = (hit: SearchHit) => `${hit.name}${hit.by ? ` by ${hit.by}` : ''}`

  async function pick(args: Record<string, unknown>): Promise<SearchHit> {
    const kind = (['track', 'album', 'artist', 'playlist'] as const).includes(args.type as SearchKind)
      ? (args.type as SearchKind)
      : 'track'
    if (typeof args.uri === 'string' && /^spotify:(track|album|artist|playlist|episode):\w+$/.test(args.uri)) {
      return { uri: args.uri, name: args.uri, by: '', kind }
    }
    const query = String(args.query ?? '').trim()
    if (!query) throw fail('invalid_params', 'Give a query, such as "Midnight City M83", or a spotify: uri.')
    const [hit] = await search(query, kind, 1)
    if (!hit) throw fail('not_found', `Spotify found no ${kind} for "${query}".`)
    return hit
  }

  /** Tells open panels and the status bar after Spotify has had a moment to catch up. */
  function announce(): void {
    setTimeout(() => {
      void state().then((next) => post('player.changed', next))
    }, 800)
  }

  const queryArgs = {
    query: { type: 'string', description: 'What to search for, such as "Midnight City M83".' },
    uri: { type: 'string', description: 'A spotify: uri from spotify_search, used instead of query.' },
    type: {
      type: 'string',
      enum: ['track', 'album', 'artist', 'playlist'],
      description: 'What to look for. Defaults to track.'
    }
  }

  const tools: McpTool[] = [
    {
      name: 'spotify_play',
      description:
        'Play a song on Spotify through this Mac\'s speakers, starting the Spotify app if needed. ' +
        'Searches for the query and plays the best match; type album, artist or playlist plays that instead. ' +
        'Needs Spotify Premium.',
      inputSchema: { type: 'object', properties: queryArgs },
      async run(args) {
        await requireLogin()
        const hit = await pick(args)
        const device = await ensureMac()
        const body = /^spotify:(track|episode):/.test(hit.uri) ? { uris: [hit.uri] } : { context_uri: hit.uri }
        const response = await api('PUT', `/me/player/play?device_id=${encodeURIComponent(device.id ?? '')}`, body)
        if (!response.ok) throw fail('play_failed', await apiError(response))
        announce()
        return `Playing ${describeHit(hit)} on this Mac.`
      }
    },
    {
      name: 'spotify_queue',
      description: 'Add a song to the Spotify queue so it plays after the current one.',
      inputSchema: { type: 'object', properties: { query: queryArgs.query, uri: queryArgs.uri } },
      async run(args) {
        await requireLogin()
        const hit = await pick({ ...args, type: 'track' })
        const response = await api('POST', `/me/player/queue?uri=${encodeURIComponent(hit.uri)}`)
        if (!response.ok) throw fail('queue_failed', await apiError(response))
        return `Queued ${describeHit(hit)}.`
      }
    },
    {
      name: 'spotify_search',
      description: 'Search Spotify and list matches with their spotify: uris, to choose one for spotify_play.',
      inputSchema: {
        type: 'object',
        properties: {
          query: queryArgs.query,
          type: queryArgs.type,
          limit: { type: 'integer', minimum: 1, maximum: 10, description: 'How many results. Defaults to 5.' }
        },
        required: ['query']
      },
      async run(args) {
        await requireLogin()
        const kind = (args.type as SearchKind) ?? 'track'
        const limit = Math.min(10, Math.max(1, Number(args.limit) || 5))
        const hits = await search(String(args.query ?? ''), kind, limit)
        if (hits.length === 0) return 'No matches.'
        return hits.map((hit, index) => `${index + 1}. ${describeHit(hit)} (${hit.uri})`).join('\n')
      }
    },
    {
      name: 'spotify_control',
      description:
        'Control Spotify playback: play, pause, next, previous, or to_mac to move the sound from another device (such as an iPhone) to this Mac.',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['play', 'pause', 'next', 'previous', 'to_mac'] } },
        required: ['action']
      },
      async run(args) {
        await requireLogin()
        const action = String(args.action)
        if (!['play', 'pause', 'next', 'previous', 'to_mac'].includes(action)) {
          throw fail('invalid_params', `Unknown action: ${action}`)
        }
        const next = action === 'to_mac' ? await toMac() : await control(action as PlayerAction)
        post('player.changed', next)
        if (next.message) throw fail('control_failed', next.message)
        return next.track
          ? `${next.playing ? 'Playing' : 'Paused'}: ${next.track.name} by ${next.track.artists}${next.device ? ` on ${where(next.device)}` : ''}.`
          : 'Done.'
      }
    },
    {
      name: 'spotify_volume',
      description:
        'Read or change the Spotify volume on the device playing now. change moves it up or down in points ' +
        'of 100: "v+" or "louder" is change 10, "v-" or "quieter" is change -10. percent sets a level from ' +
        '0 to 100. With neither, it says the volume now.',
      inputSchema: {
        type: 'object',
        properties: {
          change: { type: 'integer', minimum: -100, maximum: 100, description: 'Points to add; negative to turn down.' },
          percent: { type: 'integer', minimum: 0, maximum: 100, description: 'The level to set, instead of change.' }
        }
      },
      async run(args) {
        await requireLogin()
        const asked = args.percent !== undefined || args.change !== undefined
        const next = !asked
          ? await state()
          : await setVolume(
              args.percent !== undefined ? { percent: Number(args.percent) } : { change: Number(args.change) }
            )
        if (next.message) throw fail('volume_failed', next.message)
        if (!next.device) throw fail('no_device', 'No active device. Start playing something in the Spotify app first.')
        if (next.device.volume === null) {
          throw fail('volume_failed', `Spotify cannot change the volume of ${where(next.device)}.`)
        }
        if (asked) post('player.changed', next)
        return `Volume ${next.device.volume}% on ${where(next.device)}.`
      }
    },
    {
      name: 'spotify_devices',
      description:
        'List where Spotify can play: Spotify Connect devices (this Mac, phones, speakers, TVs) and this ' +
        "Mac's sound outputs (built-in speakers, Bluetooth headphones and speakers, AirPlay, HDMI, USB).",
      inputSchema: { type: 'object', properties: {} },
      async run() {
        await requireLogin()
        const [devices, outputs] = await Promise.all([listDevices(), listOutputs().catch(() => [])])
        const connect = devices.map(
          (device) =>
            `- ${device.isThisMac ? `This Mac${device.id === THIS_MAC ? ' (Spotify opens when chosen)' : ` (${device.name})`}` : device.name}` +
            `${device.type ? `, ${device.type}` : ''}${device.active ? ', playing now' : ''}`
        )
        const kinds: Record<MacOutput['kind'], string> = {
          builtin: 'built-in', display: 'display', wired: 'wired', bluetooth: 'Bluetooth', airplay: 'AirPlay'
        }
        const sound = outputs.map(
          (output) =>
            `- ${output.name}, ${kinds[output.kind]}${output.active ? ', current output' : ''}` +
            `${output.kind === 'bluetooth' && !output.connected ? ', paired (connects when chosen)' : ''}`
        )
        return [
          'Spotify devices:',
          ...connect,
          ...(sound.length > 0 ? ['', 'Sound from this Mac:', ...sound] : [])
        ].join('\n')
      }
    },
    {
      name: 'spotify_transfer',
      description:
        'Move what Spotify plays to a device by name and keep it playing: a Spotify Connect device such as ' +
        '"iPhone" or "this Mac", or one of this Mac\'s sound outputs such as "AirPods", a Bluetooth speaker ' +
        'or an AirPlay TV. spotify_devices lists the names.',
      inputSchema: {
        type: 'object',
        properties: { device: { type: 'string', description: 'The device or output name, or part of it.' } },
        required: ['device']
      },
      async run(args) {
        await requireLogin()
        const wanted = String(args.device ?? '').trim()
        if (!wanted) throw fail('invalid_params', 'Say which device to play on.')
        const devices = await listDevices()
        const mac = /^(this )?(mac|computer|laptop)$/i.test(wanted)
        const connect = mac ? devices.filter((device) => device.isThisMac) : byName(devices, wanted)
        if (connect.length === 1) {
          const next = await transfer(connect[0].id)
          post('player.changed', next)
          if (next.message) throw fail('transfer_failed', next.message)
          return `Moved Spotify to ${connect[0].isThisMac ? 'this Mac' : connect[0].name}.`
        }
        const outputs = await listOutputs().catch(() => [])
        const sound = connect.length === 0 ? byName(outputs, wanted) : []
        if (sound.length === 1) {
          const output = sound[0]
          const next = await selectOutput(output.id, output.name)
          post('player.changed', next)
          if (output.kind === 'airplay') return `Spotify plays on this Mac. ${next.message ?? ''}`.trim()
          if (next.message) throw fail('transfer_failed', next.message)
          return `Playing on this Mac through ${output.name}.`
        }
        const names = [
          ...devices.map((device) => (device.isThisMac ? 'this Mac' : device.name)),
          ...outputs.map((output) => output.name)
        ].join(', ')
        throw fail(
          'no_device',
          connect.length + sound.length > 1
            ? `More than one device matches "${wanted}": ${names}.`
            : `No device called "${wanted}". Devices: ${names}.`
        )
      }
    },
    {
      name: 'spotify_now_playing',
      description: 'Say what Spotify is playing now and on which device.',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const now = await state()
        if (now.connection !== 'connected') return 'Spotify is not connected. Connect it in the Turntable panel in Orca.'
        if (!now.track) return now.message ?? 'Nothing is playing.'
        return `${now.playing ? 'Playing' : 'Paused'}: ${now.track.name} by ${now.track.artists} (album ${now.track.album})${now.device ? ` on ${where(now.device)}` : ''}.`
      }
    }
  ]

  mcpServer = startMcpServer({
    port: system.mcpPort,
    tools,
    info: { name: 'spotify-cd', version: '2.3.0' },
    log: (message) => orca.log(message)
  })

  orca.commands.register('toggle', async () => {
    const now = await state()
    const next = await control(now.playing ? 'pause' : 'play')
    post('player.changed', next)
    return next.message ?? (next.playing ? 'Playing' : 'Paused')
  })

  // The status bar item keeps this worker running, so the MCP server stays up for agents.
  statusTimer = setInterval(() => {
    void orca.secrets.get(REFRESH).then((token) => (token ? state() : null)).catch(() => {})
  }, STATUS_POLL_MS)
  void state().catch(() => {})
}

function respond(response: import('node:http').ServerResponse, text: string): void {
  const safe = text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  response
    .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(
      `<!doctype html><meta charset="utf-8"><title>Turntable for Spotify</title>` +
        `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">` +
        `<p>${safe}</p></body>`
    )
}
