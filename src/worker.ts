// The plugin's worker: Spotify login (PKCE through a loopback callback), playback state and
// controls. Orca starts it on the panel's first plugin.request; a save restarts it, so tokens
// live in orca.secrets and the Client ID in orca.settings.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  ACCOUNTS,
  API,
  buildAuthorizeUrl,
  createPkce,
  describeError,
  findThisMac,
  isClientId,
  isSpotifyImageUrl,
  mapPlayback,
  normalizeName,
  redirectUriFor,
  type SpotifyDevice,
  type SpotifyPlayback
} from './spotify'

const REFRESH = 'refreshToken'
const ACCESS = 'accessToken'
const EXPIRES = 'accessExpiresAt'
const LOGIN_WINDOW_MS = 5 * 60_000
const ART_LIMIT = 700_000
const DEVICE_WAIT_MS = 15_000
const WEB_PLAYER = 'https://open.spotify.com'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const run = (file: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(file, args, { timeout: 5000 }, (error, stdout) => resolve(error ? '' : stdout.trim()))
  )

/** What the worker asks of the Mac itself; tests replace it so nothing is launched. */
export const system = {
  /** The names Spotify may give this Mac's device. */
  async macNames(): Promise<string[]> {
    const names = [hostname()]
    if (process.platform === 'darwin') {
      names.push(await run('scutil', ['--get', 'ComputerName']))
      names.push(await run('scutil', ['--get', 'LocalHostName']))
    }
    return names.filter(Boolean)
  },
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

export function deactivate(): void {
  openServer?.close()
  openServer = null
}

export default function activate(orca: OrcaWorkerApi): void {
  let pending: PendingLogin | null = null
  let lastMessage: string | null = null
  let retryAfter = 0
  const art = new Map<string, string>()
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
    return { name: device.name, type: device.type ?? '', isThisMac }
  }

  async function findMac(): Promise<SpotifyDevice | null> {
    const response = await api('GET', '/me/player/devices')
    if (!response.ok) return null
    const { devices } = (await response.json()) as { devices?: SpotifyDevice[] }
    const device = findThisMac(devices ?? [], await names())
    macId = device?.id ?? macId
    return device
  }

  /** Moves playback to this Mac, starting Spotify there first when it is not running. */
  async function toMac(): Promise<PlayerState> {
    let message: string | null = null
    try {
      let device = await findMac()
      if (!device) {
        const started = await system.startPlayer()
        if (started === 'none') {
          return { ...(await state()), message: 'Open Spotify on this Mac, then try again.' }
        }
        const until = Date.now() + DEVICE_WAIT_MS
        while (!device && Date.now() < until) {
          await sleep(1000)
          device = await findMac()
        }
        if (!device) {
          message =
            started === 'app'
              ? 'The Spotify app on this Mac is still starting. Press again in a moment.'
              : 'Log in to the Spotify web player that opened in your browser, then press again. The Spotify app for Mac works best.'
          return { ...(await state()), message }
        }
      }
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

  async function state(): Promise<PlayerState> {
    const { clientId, redirectUri } = await config()
    const base: PlayerState = {
      connection: 'connected',
      redirectUri,
      playing: false,
      track: null,
      device: null,
      message: null
    }
    if (!isClientId(clientId)) return { ...base, connection: 'needs-client-id' }
    if (!(await orca.secrets.get(REFRESH))) {
      return { ...base, connection: 'disconnected', message: lastMessage }
    }
    try {
      const response = await api('GET', '/me/player?additional_types=episode')
      if (response.status === 204) return base
      if (!response.ok) return { ...base, message: await apiError(response) }
      const playback = (await response.json()) as SpotifyPlayback & { device?: SpotifyDevice }
      lastMessage = null
      return { ...base, ...mapPlayback(playback), device: await describeDevice(playback.device) }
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
          void state().then((next) => orca.panels.post('player.changed', next))
        },
        (error: Error) => {
          lastMessage = error.message
          respond(response, `Spotify login failed: ${error.message}`)
          stopLogin()
          void state().then((next) => orca.panels.post('player.changed', next))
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

  orca.panels.handle('player.state', () => state())

  orca.panels.handle('player.control', async ({ action }) => {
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
  })

  orca.panels.handle('player.toMac', () => toMac())

  orca.panels.handle('art.get', async ({ url }) => {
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

  orca.panels.handle('auth.start', (input) => startLogin(input?.clientId))

  orca.panels.handle('auth.disconnect', async () => {
    stopLogin()
    await forget()
    lastMessage = null
    return state()
  })
}

function respond(response: import('node:http').ServerResponse, text: string): void {
  const safe = text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  response
    .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(
      `<!doctype html><meta charset="utf-8"><title>Spotify CD</title>` +
        `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">` +
        `<p>${safe}</p></body>`
    )
}
