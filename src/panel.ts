// The panel: a CD that spins while Spotify plays, with the album art printed on it, the song
// name above and the controls below. Orca wraps this module in a page (an "html" panel), so it
// draws with the DOM. Panels cannot reach the network; the worker fetches everything.
export {}

const POLL_MS = 3000
const DASHBOARD = 'https://developer.spotify.com/dashboard'

const icons = {
  previous: '<path d="M6 5h2v14H6zM20 5v14L9.5 12z"/>',
  next: '<path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>',
  speaker: '<path d="M4 9h4l5-4v14l-5-4H4zM16 8.5a5 5 0 0 1 0 7l-1.4-1.4a3 3 0 0 0 0-4.2zM18.5 6a8.5 8.5 0 0 1 0 12l-1.4-1.4a6.5 6.5 0 0 0 0-9.2z"/>',
  laptop: '<path d="M5 5h14a1 1 0 0 1 1 1v9H4V6a1 1 0 0 1 1-1zm1 2v6h12V7zM2 17h20v1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>'
}
const svg = (path: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`

const style = document.createElement('style')
style.textContent = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
  background: var(--orca-background);
  color: var(--orca-foreground);
  font: 13px/1.4 var(--orca-font-sans, system-ui, sans-serif);
}
.app { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 18px 16px 20px; }
.title {
  width: 100%; text-align: center; font-size: 15px; font-weight: 650; letter-spacing: -0.01em;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  min-height: 1.4em;
}
.artist {
  width: 100%; margin-top: -10px; text-align: center; color: var(--orca-muted-foreground);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-height: 1.4em;
}

.stage { position: relative; width: min(100%, 260px); aspect-ratio: 1; }
.disc, .sheen, .shine { position: absolute; inset: 0; border-radius: 50%; }
.disc {
  /* The bare disc: brushed silver, with a real hole cut through the middle. */
  background:
    repeating-radial-gradient(circle, rgba(255,255,255,.05) 0 1px, transparent 1px 3px),
    conic-gradient(from 20deg, #cfd3d8, #8e949b, #e9ecef, #9aa0a6, #d7dade, #858b92, #cfd3d8);
  -webkit-mask: radial-gradient(circle, transparent 0 7%, #000 calc(7% + .5px));
          mask: radial-gradient(circle, transparent 0 7%, #000 calc(7% + .5px));
  box-shadow: 0 10px 30px rgba(0,0,0,.35);
  animation: spin 3.6s linear infinite;
  animation-play-state: paused;
}
.playing .disc { animation-play-state: running; }
@media (prefers-reduced-motion: reduce) { .disc { animation-duration: 14s; } }
@keyframes spin { to { transform: rotate(360deg); } }

/* The album art is printed on the disc, outside the clear hub. */
.art {
  position: absolute; inset: 0; border-radius: 50%;
  background: center / cover no-repeat;
  -webkit-mask: radial-gradient(circle, transparent 0 18%, #000 calc(18% + .5px));
          mask: radial-gradient(circle, transparent 0 18%, #000 calc(18% + .5px));
  opacity: 0; transition: opacity .4s ease;
}
.art.shown { opacity: 1; }
.ring { position: absolute; border-radius: 50%; border: 1px solid rgba(255,255,255,.55); }
.ring.hub { inset: 32%; background: radial-gradient(circle, rgba(255,255,255,.35), rgba(200,205,210,.2)); }
.ring.inner { inset: 41%; border-color: rgba(0,0,0,.25); }
.ring.rim { inset: 0; border-color: rgba(255,255,255,.35); }
.marker {
  /* A small sticker on the hub so the spin is visible even without art. */
  position: absolute; left: 50%; top: 34%; width: 6%; height: 3%; margin-left: -3%;
  border-radius: 2px; background: rgba(0,0,0,.25);
}

/* Light catching the disc: it stays still while the disc turns underneath. */
.sheen {
  pointer-events: none;
  background: conic-gradient(from 200deg,
    transparent 0 8%, rgba(255,0,170,.16) 12%, rgba(0,210,255,.18) 16%, rgba(255,240,0,.14) 20%,
    transparent 26% 58%, rgba(0,255,170,.14) 62%, rgba(170,0,255,.16) 66%, transparent 72%);
  mix-blend-mode: screen;
  -webkit-mask: radial-gradient(circle, transparent 0 18%, #000 calc(18% + .5px));
          mask: radial-gradient(circle, transparent 0 18%, #000 calc(18% + .5px));
}
.shine {
  pointer-events: none;
  background: linear-gradient(135deg, rgba(255,255,255,.28), transparent 45%);
  -webkit-mask: radial-gradient(circle, transparent 0 7%, #000 calc(7% + .5px));
          mask: radial-gradient(circle, transparent 0 7%, #000 calc(7% + .5px));
}

.controls { display: flex; align-items: center; gap: 14px; }
button { font: inherit; color: inherit; cursor: pointer; }
button:disabled { cursor: default; opacity: .45; }
.ctrl {
  display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%;
  border: 1px solid var(--orca-border); background: var(--orca-secondary);
  color: var(--orca-secondary-foreground);
}
.ctrl.main { width: 50px; height: 50px; background: var(--orca-primary); color: var(--orca-primary-foreground); border: 0; }
.ctrl svg { width: 18px; height: 18px; fill: currentColor; }
.ctrl.main svg { width: 22px; height: 22px; }
.ctrl:not(:disabled):hover { filter: brightness(1.1); }
.ctrl:focus-visible, .btn:focus-visible, input:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 2px; }

.device {
  display: flex; align-items: center; justify-content: center; gap: 5px; max-width: 100%;
  margin-top: -8px; font-size: 11px; color: var(--orca-muted-foreground);
}
.device:empty { display: none; }
.device svg { width: 13px; height: 13px; flex: none; fill: currentColor; }
.device span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.device.here { color: var(--orca-foreground); }
.btn.to-mac { display: inline-flex; align-items: center; gap: 6px; }
.btn.to-mac svg { width: 15px; height: 15px; fill: currentColor; }
.btn.to-mac[hidden] { display: none; }
.message { color: var(--orca-muted-foreground); text-align: center; font-size: 12px; max-width: 280px; }
.message:empty { display: none; }

.setup {
  width: 100%; max-width: 300px; display: flex; flex-direction: column; gap: 8px;
  padding: 12px; border: 1px solid var(--orca-border); border-radius: var(--orca-radius, 8px);
  background: var(--orca-card); color: var(--orca-card-foreground);
}
.setup[hidden] { display: none; }
.setup ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
.setup code {
  font: 11px var(--orca-font-mono, ui-monospace, monospace); padding: 1px 4px; border-radius: 4px;
  background: var(--orca-muted); word-break: break-all; user-select: all;
}
.setup input {
  width: 100%; padding: 6px 8px; border-radius: 6px; font: 12px var(--orca-font-mono, monospace);
  border: 1px solid var(--orca-input); background: var(--orca-background); color: var(--orca-foreground);
}
.btn {
  padding: 6px 10px; border-radius: 6px; border: 1px solid var(--orca-border);
  background: var(--orca-secondary); color: var(--orca-secondary-foreground);
}
.btn.primary { background: var(--orca-primary); color: var(--orca-primary-foreground); border: 0; }
.link { background: none; border: 0; padding: 0; color: var(--orca-muted-foreground); text-decoration: underline; font-size: 11px; }
.url { font-size: 11px; word-break: break-all; color: var(--orca-muted-foreground); }
.url:empty { display: none; }
`
document.head.append(style)

const app = document.createElement('div')
app.className = 'app'
app.innerHTML = `
  <div class="title" id="title"></div>
  <div class="artist" id="artist"></div>
  <div class="device" id="device"></div>
  <div class="stage" id="stage" role="img">
    <div class="disc">
      <div class="art" id="art"></div>
      <div class="ring rim"></div>
      <div class="ring hub"></div>
      <div class="ring inner"></div>
      <div class="marker"></div>
    </div>
    <div class="sheen"></div>
    <div class="shine"></div>
  </div>
  <div class="controls">
    <button class="ctrl" id="previous" aria-label="Previous">${svg(icons.previous)}</button>
    <button class="ctrl main" id="toggle" aria-label="Play">${svg(icons.play)}</button>
    <button class="ctrl" id="next" aria-label="Next">${svg(icons.next)}</button>
  </div>
  <button class="btn to-mac" id="to-mac" hidden>${svg(icons.laptop)}<span>Play on this Mac</span></button>
  <div class="message" id="message" role="status"></div>
  <div class="setup" id="needs-id" hidden>
    <strong>Connect your Spotify account</strong>
    <ol>
      <li>Create an app in the <button class="link" id="dashboard">Spotify developer dashboard</button>. Pick <em>Web API</em>.</li>
      <li>Add this Redirect URI to the app: <code id="redirect"></code></li>
      <li>Paste the app's Client ID here.</li>
    </ol>
    <input id="client-id" placeholder="Client ID" autocomplete="off" spellcheck="false" />
    <button class="btn primary" id="connect-new">Connect Spotify</button>
  </div>
  <div class="setup" id="disconnected" hidden>
    <span>Log in to show what you are playing.</span>
    <button class="btn primary" id="connect">Connect Spotify</button>
    <button class="link" id="change-id">Use another Client ID</button>
  </div>
  <div class="url" id="auth-url"></div>
  <button class="link" id="disconnect" hidden>Disconnect Spotify</button>
`
document.body.append(app)

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const el = {
  title: $('title'),
  artist: $('artist'),
  device: $('device'),
  toMac: $<HTMLButtonElement>('to-mac'),
  stage: $('stage'),
  art: $('art'),
  previous: $<HTMLButtonElement>('previous'),
  toggle: $<HTMLButtonElement>('toggle'),
  next: $<HTMLButtonElement>('next'),
  message: $('message'),
  needsId: $('needs-id'),
  disconnected: $('disconnected'),
  redirect: $('redirect'),
  clientId: $<HTMLInputElement>('client-id'),
  authUrl: $('auth-url'),
  disconnect: $<HTMLButtonElement>('disconnect')
}

let current: PlayerState | null = null
let artUrl: string | null = null
let busy = false
let forceSetup = false

function render(next: PlayerState): void {
  current = next
  const connected = next.connection === 'connected'
  const track = next.track

  app.classList.toggle('playing', connected && next.playing && !!track)
  el.title.textContent = track?.name ?? (connected ? 'Nothing playing' : 'Spotify CD')
  el.artist.textContent = track?.artists ?? ''
  el.stage.setAttribute(
    'aria-label',
    track ? `${track.album || track.name} cover on a ${next.playing ? 'spinning' : 'stopped'} CD` : 'Empty CD'
  )

  el.toggle.innerHTML = svg(next.playing ? icons.pause : icons.play)
  el.toggle.setAttribute('aria-label', next.playing ? 'Pause' : 'Play')
  for (const button of [el.previous, el.toggle, el.next]) button.disabled = !connected || busy

  const device = connected ? next.device : null
  el.device.classList.toggle('here', !!device?.isThisMac)
  el.device.innerHTML = device
    ? `${svg(icons.speaker)}<span></span>`
    : ''
  const label = el.device.querySelector('span')
  if (label && device) label.textContent = device.isThisMac ? 'Playing on this Mac' : `Playing on ${device.name}`
  el.toMac.hidden = !connected || !!device?.isThisMac
  el.toMac.disabled = busy

  el.message.textContent = next.message ?? ''
  el.redirect.textContent = next.redirectUri
  el.needsId.hidden = !(next.connection === 'needs-client-id' || (forceSetup && !connected))
  el.disconnected.hidden = next.connection !== 'disconnected' || forceSetup
  el.disconnect.hidden = !connected
  if (connected) el.authUrl.textContent = ''

  void showArt(track?.artUrl ?? null)
}

async function showArt(url: string | null): Promise<void> {
  if (url === artUrl) return
  artUrl = url
  if (!url) {
    el.art.classList.remove('shown')
    return
  }
  try {
    const { dataUrl } = await orca.plugin.request('art.get', { url })
    if (artUrl !== url) return
    el.art.style.backgroundImage = `url("${dataUrl}")`
    el.art.classList.add('shown')
  } catch {
    if (artUrl === url) el.art.classList.remove('shown')
  }
}

function fail(error: unknown): void {
  el.message.textContent = error instanceof Error ? error.message : String(error)
}

async function refresh(): Promise<void> {
  if (busy) return
  try {
    render(await orca.plugin.request('player.state'))
  } catch (error) {
    fail(error)
  }
}

async function control(action: PlayerAction): Promise<void> {
  if (busy || !current) return
  busy = true
  // Spin or stop right away; the worker's answer corrects it.
  if (action === 'play' || action === 'pause') render({ ...current, playing: action === 'play' })
  try {
    // Play may first start Spotify on this Mac, which takes a few seconds.
    const next = await orca.plugin.request('player.control', { action }, { timeoutMs: 45_000 })
    busy = false
    render(next)
  } catch (error) {
    busy = false
    fail(error)
    if (current) render(current)
  }
}

async function moveToMac(): Promise<void> {
  if (busy || !current) return
  busy = true
  render(current)
  el.message.textContent = 'Moving Spotify to this Mac…'
  try {
    // Starting the Spotify app can take a few seconds.
    const next = await orca.plugin.request('player.toMac', undefined, { timeoutMs: 45_000 })
    busy = false
    render(next)
  } catch (error) {
    busy = false
    fail(error)
    if (current) render(current)
  }
}

async function connect(clientId?: string): Promise<void> {
  el.authUrl.textContent = ''
  try {
    const { url } = await orca.plugin.request('auth.start', clientId === undefined ? {} : { clientId })
    forceSetup = false
    el.message.textContent = 'Finish logging in in your browser…'
    const opened = await orca.shell?.openExternal(url).catch(() => null)
    if (!opened?.opened) {
      el.message.textContent = 'Open this link in your browser to log in:'
      el.authUrl.textContent = url
    }
    await refresh()
  } catch (error) {
    fail(error)
  }
}

el.toMac.addEventListener('click', () => void moveToMac())
el.previous.addEventListener('click', () => void control('previous'))
el.next.addEventListener('click', () => void control('next'))
el.toggle.addEventListener('click', () => void control(current?.playing ? 'pause' : 'play'))
$('connect').addEventListener('click', () => void connect())
$('connect-new').addEventListener('click', () => void connect(el.clientId.value))
el.clientId.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') void connect(el.clientId.value)
})
$('change-id').addEventListener('click', () => {
  forceSetup = true
  if (current) render(current)
  el.clientId.focus()
})
$('dashboard').addEventListener('click', () => void orca.shell?.openExternal(DASHBOARD))
el.disconnect.addEventListener('click', async () => {
  try {
    render(await orca.plugin.request('auth.disconnect'))
  } catch (error) {
    fail(error)
  }
})

orca.plugin.on('player.changed', (state) => render(state))

// Poll only while the panel is visible: Spotify has no push API for playback.
let timer: ReturnType<typeof setInterval> | undefined
function schedule(): void {
  clearInterval(timer)
  if (document.visibilityState === 'visible') timer = setInterval(() => void refresh(), POLL_MS)
}
document.addEventListener('visibilitychange', () => {
  schedule()
  if (document.visibilityState === 'visible') void refresh()
})
schedule()
void refresh()
