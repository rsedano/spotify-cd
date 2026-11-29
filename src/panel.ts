// The panel: a record that spins on a turntable while Spotify plays, with the album art on its label, the song
// name above and the controls below. Orca wraps this module in a page (an "html" panel), so it
// draws with the DOM. Panels cannot reach the network; the worker fetches everything.
import { currentLine, karaokeWords, wordFill, type KaraokeWord } from './lyrics'
import { createWave, drawWave, feedWave, paletteFrom, stepWave } from './wave'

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

/* The turntable: a walnut deck with a platter, the record on it and a tonearm. */
.stage {
  position: relative; width: min(100%, 320px); aspect-ratio: 1; border-radius: 16px; overflow: hidden;
  background:
    radial-gradient(120% 90% at 30% 0%, rgba(255,255,255,.10), transparent 60%),
    repeating-linear-gradient(95deg, rgba(0,0,0,.10) 0 2px, transparent 2px 7px, rgba(255,255,255,.035) 7px 9px, transparent 9px 15px),
    linear-gradient(160deg, #5a3a24, #3b2416 55%, #2a190f);
  box-shadow: 0 14px 30px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.18), inset 0 -2px 6px rgba(0,0,0,.35);
}
/* The music wave glows on the deck, around the platter. */
.wave { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.wave-note { margin-top: -6px; max-width: 280px; text-align: center; font-size: 11px; color: var(--orca-muted-foreground); }
.wave-note:empty { display: none; }
.platter, .disc, .sheen { position: absolute; border-radius: 50%; }
.platter {
  /* The aluminium platter: its strobe dots show around the record and turn with it. */
  inset: 12%;
  background:
    radial-gradient(circle, transparent 0 93%, rgba(0,0,0,.35) 93% 94%, transparent 94%),
    repeating-conic-gradient(#d9dce0 0 3deg, #6f747a 3deg 6deg);
  box-shadow: 0 6px 18px rgba(0,0,0,.55), 0 0 0 1px rgba(0,0,0,.4);
}
.platter, .disc { animation: spin 24s linear infinite; animation-play-state: paused; }
.playing .platter, .playing .disc { animation-play-state: running; }
@media (prefers-reduced-motion: reduce) { .platter, .disc { animation-duration: 60s; } }
@keyframes spin { to { transform: rotate(360deg); } }
.disc {
  /* The record: black vinyl with fine grooves and the quiet gaps between tracks. */
  inset: 14%;
  background:
    radial-gradient(circle, transparent 0 36%, rgba(0,0,0,.6) 36% 38%, transparent 38%),
    radial-gradient(circle, transparent 0 52%, rgba(255,255,255,.05) 52% 53%, transparent 53% 65%,
      rgba(255,255,255,.05) 65% 66%, transparent 66% 79%, rgba(255,255,255,.05) 79% 80%, transparent 80% 96%,
      rgba(255,255,255,.08) 96% 97.5%, transparent 97.5%),
    repeating-radial-gradient(circle, #141416 0 1px, #0a0a0b 1px 2px);
  box-shadow: 0 0 0 1px rgba(0,0,0,.6), 0 2px 4px rgba(0,0,0,.5);
}
/* The center label is the album art. */
.label {
  position: absolute; inset: 32%; border-radius: 50%; overflow: hidden;
  background: radial-gradient(circle, #f1e6cf, #d9c7a3);
  box-shadow: 0 0 0 1px rgba(0,0,0,.5);
}
.art {
  position: absolute; inset: 0; border-radius: 50%;
  background: center / cover no-repeat;
  opacity: 0; transition: opacity .4s ease;
}
.art.shown { opacity: 1; }
.marker {
  /* A mark on the label so the spin is visible even without art. */
  position: absolute; left: 50%; top: 12%; width: 22%; height: 7%; margin-left: -11%;
  border-radius: 2px; background: rgba(0,0,0,.3);
}
/* Light falling on the vinyl: it stays still while the record turns underneath. */
.sheen {
  inset: 14%; pointer-events: none;
  background: conic-gradient(from -40deg,
    transparent 0 3%, rgba(255,255,255,.16) 8%, transparent 14% 50%,
    rgba(255,255,255,.11) 57%, transparent 63%);
  -webkit-mask: radial-gradient(circle, transparent 0 18.5%, #000 19%);
          mask: radial-gradient(circle, transparent 0 18.5%, #000 19%);
}
.spindle {
  position: absolute; left: 50%; top: 50%; width: 3.2%; height: 3.2%; transform: translate(-50%, -50%);
  border-radius: 50%; background: radial-gradient(circle at 35% 35%, #fff, #9aa0a6 60%, #4b5056);
  box-shadow: 0 1px 2px rgba(0,0,0,.6);
}
/* The tonearm: it rests beside the platter, drops onto the record while the song plays and
   moves inward as the song goes on. */
.tonearm { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.tonearm .arm {
  transform-box: view-box; transform-origin: 86px 14px; transform: rotate(var(--arm, -6deg));
  transition: transform 1.2s cubic-bezier(.3,.7,.3,1);
  filter: drop-shadow(1.5px 2.5px 1.5px rgba(0,0,0,.55));
}
/* The speed and the light that shows it is turning. */
.speed {
  position: absolute; left: 5%; bottom: 4.5%; display: flex; align-items: center; gap: 5px;
  font: 600 9px/1 var(--orca-font-sans, system-ui, sans-serif); letter-spacing: .06em; color: rgba(255,240,225,.55);
}
.speed i { width: 6px; height: 6px; border-radius: 50%; background: #4a2c1a; box-shadow: inset 0 1px 1px rgba(0,0,0,.5); }
.playing .speed i { background: #ff5a3c; box-shadow: 0 0 6px #ff5a3c; }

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
.lyrics { width: 100%; max-width: 320px; border-top: 1px solid var(--orca-border); padding-top: 10px; }
.lyrics[hidden] { display: none; }
.lyrics-head {
  display: flex; align-items: center; justify-content: space-between;
  font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
  color: var(--orca-muted-foreground);
}
.lyrics-head .link { text-transform: none; letter-spacing: 0; font-weight: 400; }
.lyrics-tools { display: flex; align-items: center; gap: 10px; }
.sync { display: inline-flex; align-items: center; gap: 2px; text-transform: none; letter-spacing: 0; font-weight: 400; }
.sync[hidden] { display: none; }
.sync button {
  height: 20px; min-width: 20px; padding: 0 5px; border-radius: 10px; font-size: 11px; line-height: 1;
  border: 1px solid var(--orca-border); background: transparent; color: var(--orca-muted-foreground);
}
.sync button:hover { color: var(--orca-foreground); }
.sync .offset { border-color: transparent; min-width: 44px; font-variant-numeric: tabular-nums; }
.sync .offset.moved { color: var(--orca-foreground); }
.lyrics-body {
  position: relative; margin-top: 6px; max-height: 230px; overflow-y: auto; text-align: center;
  padding: 36px 6px; scrollbar-width: none;
  -webkit-mask: linear-gradient(transparent, #000 16%, #000 84%, transparent);
          mask: linear-gradient(transparent, #000 16%, #000 84%, transparent);
}
.lyrics-body::-webkit-scrollbar { display: none; }
.lyrics-body[hidden] { display: none; }
.lyrics-body p {
  margin: 0; padding: 4px 0; font-size: 13px; line-height: 1.35;
  color: var(--orca-muted-foreground); transition: color .3s ease, opacity .3s ease, transform .3s ease;
}
.lyrics-body p.past { opacity: .5; }
.lyrics-body p.current { color: var(--orca-foreground); font-weight: 700; font-size: 15px; }
/* Karaoke: each word of the line being sung fills in, left to right, as the singer reaches it. */
.app { --karaoke: var(--orca-foreground); --karaoke-dim: color-mix(in srgb, var(--orca-foreground) 35%, transparent); }
html.dark .app.tinted { --karaoke: hsl(var(--k-h) var(--k-s) 72%); }
html.light .app.tinted { --karaoke: hsl(var(--k-h) var(--k-s) 36%); }
.lyrics-body p.current .w {
  background: linear-gradient(90deg, var(--karaoke) calc(var(--p, 0%) - 3%), var(--karaoke-dim) calc(var(--p, 0%) + 3%));
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.lyrics-body .plain { white-space: pre-line; color: var(--orca-foreground); font-size: 12.5px; line-height: 1.5; }
.lyrics-body .note { color: var(--orca-muted-foreground); font-size: 12px; }
.lyrics-credit { margin-top: 2px; text-align: center; font-size: 10px; color: var(--orca-muted-foreground); opacity: .7; }
.lyrics-credit[hidden] { display: none; }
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
    <canvas class="wave" id="wave" aria-hidden="true"></canvas>
    <div class="platter"></div>
    <div class="disc">
      <div class="label">
        <div class="marker"></div>
        <div class="art" id="art"></div>
      </div>
    </div>
    <div class="sheen"></div>
    <div class="spindle"></div>
    <svg class="tonearm" viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id="metal" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stop-color="#f4f5f7"/><stop offset=".5" stop-color="#a7adb4"/><stop offset="1" stop-color="#d6d9dd"/>
        </linearGradient>
      </defs>
      <rect x="87.8" y="52.8" width="5.2" height="2.6" rx="1" fill="#1c120b" opacity=".8"/>
      <circle cx="86" cy="14" r="7.5" fill="#1d1d20"/>
      <circle cx="86" cy="14" r="7.5" fill="none" stroke="rgba(255,255,255,.18)" stroke-width=".6"/>
      <g class="arm" id="arm">
        <rect x="83" y="2.5" width="6" height="7" rx="1.4" fill="#2b2b2f" stroke="#5a5d63" stroke-width=".5"/>
        <path d="M86 9 V62 L84 70" fill="none" stroke="url(#metal)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="86" cy="14" r="3.6" fill="url(#metal)"/>
        <circle cx="86" cy="14" r="1.3" fill="#3a3d42"/>
        <path d="M80.6 68.6 L86.4 70.4 L84.6 77.4 L79 75.6 Z" fill="#26262a" stroke="#6b6f76" stroke-width=".45" stroke-linejoin="round"/>
        <path d="M86.2 71 L89.6 71.8" stroke="url(#metal)" stroke-width=".9" stroke-linecap="round"/>
      </g>
    </svg>
    <div class="speed"><i></i>33⅓</div>
  </div>
  <div class="wave-note" id="wave-note"></div>
  <div class="controls">
    <button class="ctrl" id="previous" aria-label="Previous">${svg(icons.previous)}</button>
    <button class="ctrl main" id="toggle" aria-label="Play">${svg(icons.play)}</button>
    <button class="ctrl" id="next" aria-label="Next">${svg(icons.next)}</button>
  </div>
  <button class="btn to-mac" id="to-mac" hidden>${svg(icons.laptop)}<span>Play on this Mac</span></button>
  <div class="message" id="message" role="status"></div>
  <section class="lyrics" id="lyrics" hidden>
    <div class="lyrics-head">
      <span>Lyrics</span>
      <span class="lyrics-tools">
        <span class="sync" id="lyrics-sync" hidden>
          <button id="lyrics-earlier" title="Show the lyrics earlier" aria-label="Show the lyrics earlier">−</button>
          <button class="offset" id="lyrics-offset" title="Lyrics timing for this song. Click to reset.">Timing</button>
          <button id="lyrics-later" title="Show the lyrics later" aria-label="Show the lyrics later">+</button>
        </span>
        <button class="link" id="lyrics-toggle" aria-controls="lyrics-body" aria-expanded="true">Hide lyrics</button>
      </span>
    </div>
    <div class="lyrics-body" id="lyrics-body"></div>
    <div class="lyrics-credit" id="lyrics-credit">Lyrics from LRCLIB</div>
  </section>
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
  arm: document.getElementById('arm') as unknown as SVGGElement,
  wave: $<HTMLCanvasElement>('wave'),
  waveNote: $('wave-note'),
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
  lyrics: $('lyrics'),
  lyricsToggle: $<HTMLButtonElement>('lyrics-toggle'),
  lyricsBody: $('lyrics-body'),
  lyricsCredit: $('lyrics-credit'),
  lyricsSync: $('lyrics-sync'),
  lyricsOffset: $<HTMLButtonElement>('lyrics-offset'),
  disconnect: $<HTMLButtonElement>('disconnect')
}

let current: PlayerState | null = null
let artUrl: string | null = null
let busy = false
let forceSetup = false

// Lyrics: shown or hidden (a plugin setting, so it sticks), what is loaded, and the song position.
let showLyrics = true
let lyricsFor: string | null = null
let lyrics: SongLyrics | null = null
let lyricLines: HTMLElement[] = []
/** Per line: its word spans and when each word is sung. */
let lyricWords: { spans: HTMLElement[]; timing: KaraokeWord[] }[] = []
let lineIndex = -2

/**
 * The song position the lyrics follow: the last reading, moved on by the time since it was taken.
 * The Spotify app on this Mac gives exact readings; the Web API's are used when it cannot.
 */
let clock = { trackId: '', positionMs: 0, at: 0, playing: false }
let lastLocalAt = 0
/** Per song, how many ms later than LRCLIB's times to show the lyrics. Kept in plugin storage. */
let offsets: Record<string, number> = {}
const OFFSET_STEP = 250

function readClock(): number {
  return clock.positionMs + (clock.playing ? Date.now() - clock.at : 0)
}

function syncClock(trackId: string, positionMs: number, sampledAt: number, playing: boolean, local: boolean): void {
  const sameTrack = clock.trackId === trackId
  if (local) lastLocalAt = Date.now()
  // A fresh reading from this Mac beats the Web API's, unless the API reports a pause or play.
  else if (sameTrack && clock.playing === playing && Date.now() - lastLocalAt < 4000) return
  if (sameTrack && clock.playing === playing) {
    const predicted = clock.positionMs + (playing ? sampledAt - clock.at : 0)
    // Small differences are reading noise; following them would make the fill twitch.
    if (Math.abs(predicted - positionMs) < 120) return
  }
  clock = { trackId, positionMs, at: sampledAt, playing }
}

const offsetFor = (id: string | undefined) => (id ? (offsets[id] ?? 0) : 0)

// The music wave: levels from the worker's audio helper, drawn in the album cover's colors.
const wave = createWave()
let waveColors = ['#e9ecef', '#9aa0a6', '#cfd3d8']
let showWave = true
let waveStatus: AudioWaveStatus = { state: 'off' }

/** Asks the worker to keep the audio helper running, while the music plays on this Mac. */
async function keepWave(): Promise<void> {
  const wanted = showWave && !!current?.playing && !!current.track && !!current.device?.isThisMac
  if (!wanted || document.visibilityState !== 'visible') return
  try {
    showWaveStatus(await orca.plugin.request('audio.start'))
  } catch {
    // The wave just stays still.
  }
}

function showWaveStatus(status: AudioWaveStatus): void {
  waveStatus = status
  const explain = status.state === 'unavailable' && (status.reason === 'permission' || status.reason === 'needs_tools')
  el.waveNote.textContent = explain && showWave ? (status.message ?? '') : ''
}

function paintWave(now: number): void {
  const canvas = el.wave
  const size = canvas.clientWidth
  if (!size) return
  const ratio = window.devicePixelRatio || 1
  if (canvas.width !== Math.round(size * ratio)) {
    canvas.width = canvas.height = Math.round(size * ratio)
  }
  const context = canvas.getContext('2d')
  if (!context) return
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  stepWave(wave, now, showWave && !!current?.playing)
  drawWave(context, size, size * 0.38, wave, waveColors, now)
  moveArm()
}

// The tonearm sits on the record while it plays: on the outer groove at the start of the song,
// near the label at the end. When the music stops it lifts back to its rest.
const REST_ANGLE = -6
let armAngle = Number.NaN
function moveArm(): void {
  const track = current?.track
  const playing = !!track && !!current?.playing && current.connection === 'connected'
  const position = readClock()
  const progress =
    track && track.durationMs > 0 && Number.isFinite(position) ? Math.min(1, Math.max(0, position / track.durationMs)) : 0
  const angle = playing ? 10 + progress * 14 : REST_ANGLE
  if (Math.abs(angle - armAngle) < 0.05) return
  armAngle = angle
  el.arm.style.setProperty('--arm', `${angle.toFixed(2)}deg`)
}

function render(next: PlayerState): void {
  current = next
  const connected = next.connection === 'connected'
  const track = next.track

  app.classList.toggle('playing', connected && next.playing && !!track)
  el.title.textContent = track?.name ?? (connected ? 'Nothing playing' : 'Turntable')
  el.artist.textContent = track?.artists ?? ''
  el.stage.setAttribute(
    'aria-label',
    track ? `${track.album || track.name} on a ${next.playing ? 'spinning' : 'stopped'} record` : 'Empty turntable'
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

  if (track) syncClock(track.id, next.progressMs, next.sampledAt, next.playing, false)
  renderLyrics()
  void keepWave()
}

function renderLyrics(): void {
  const track = current?.connection === 'connected' ? current.track : null
  el.lyrics.hidden = !track || track.episode
  el.lyricsToggle.textContent = showLyrics ? 'Hide lyrics' : 'Show lyrics'
  el.lyricsToggle.setAttribute('aria-expanded', String(showLyrics))
  el.lyricsBody.hidden = !showLyrics
  el.lyricsCredit.hidden = !showLyrics || !lyrics || lyrics.kind === 'none'
  renderOffset()
  if (!track || track.episode || !showLyrics) return
  if (lyricsFor !== track.id) void loadLyrics(track)
  else tick()
}

async function loadLyrics(track: SpotifyTrack): Promise<void> {
  lyricsFor = track.id
  lyrics = null
  lyricWords = []
  setLyricsBody('note', 'Loading lyrics…')
  let found: SongLyrics
  try {
    found = await orca.plugin.request('lyrics.get', {
      id: track.id,
      name: track.name,
      artists: track.artists,
      album: track.album,
      durationMs: track.durationMs
    })
  } catch (error) {
    if (lyricsFor === track.id) {
      setLyricsBody('note', error instanceof Error ? error.message : 'Lyrics are not available right now.')
      lyricsFor = null
    }
    return
  }
  if (lyricsFor !== track.id) return
  lyrics = found
  el.lyricsCredit.hidden = found.kind === 'none'
  if (found.kind === 'synced') {
    lyricWords = []
    el.lyricsBody.replaceChildren(
      ...found.lines.map((line, i) => {
        const p = document.createElement('p')
        const timing = karaokeWords(line, found.lines[i + 1]?.timeMs ?? null)
        const spans: HTMLElement[] = []
        if (timing.length === 0) p.textContent = '♪'
        timing.forEach((word, w) => {
          if (w > 0) p.append(' ')
          const span = document.createElement('span')
          span.className = 'w'
          span.textContent = word.text
          spans.push(span)
          p.append(span)
        })
        lyricWords.push({ spans, timing })
        return p
      })
    )
    lyricLines = Array.from(el.lyricsBody.querySelectorAll('p'))
    lineIndex = -2
    el.lyricsBody.scrollTop = 0
    renderOffset()
    void pollPosition()
    tick()
  } else if (found.kind === 'plain') setLyricsBody('plain', found.text)
  else if (found.kind === 'instrumental') setLyricsBody('note', 'Instrumental')
  else setLyricsBody('note', 'No lyrics found for this song.')
}

function setLyricsBody(kind: 'note' | 'plain', text: string): void {
  const div = document.createElement('div')
  div.className = kind
  div.textContent = text
  el.lyricsBody.replaceChildren(div)
  lyricLines = []
  el.lyricsBody.scrollTop = 0
}

/** Highlights the line being sung, fills its words as they are sung, and keeps it centered. */
function tick(): void {
  if (!showLyrics || lyrics?.kind !== 'synced' || !current) return
  const position = readClock() - offsetFor(current.track?.id)
  const index = currentLine(lyrics.lines, position + 100)
  const words = lyricWords[index]
  if (words) {
    words.timing.forEach((word, w) => {
      const fill = `${Math.round(wordFill(word, position) * 1000) / 10}%`
      const span = words.spans[w]
      if (span.style.getPropertyValue('--p') !== fill) span.style.setProperty('--p', fill)
    })
  }
  if (index === lineIndex) return
  lineIndex = index
  lyricLines.forEach((line, i) => {
    line.classList.toggle('current', i === index)
    line.classList.toggle('past', i < index)
  })
  const line = lyricLines[Math.max(index, 0)]
  if (!line) return
  el.lyricsBody.scrollTo({
    top: line.offsetTop - el.lyricsBody.clientHeight / 2 + line.offsetHeight / 2,
    behavior: 'smooth'
  })
}

function renderOffset(): void {
  const synced = showLyrics && lyrics?.kind === 'synced' && !!current?.track
  el.lyricsSync.hidden = !synced
  const offset = offsetFor(current?.track?.id)
  el.lyricsOffset.textContent =
    offset === 0 ? 'Timing' : `${offset < 0 ? '−' : '+'}${Math.abs(offset / 1000).toFixed(2).replace(/0$/, '')}s`
  el.lyricsOffset.classList.toggle('moved', offset !== 0)
}

/** Moves this song's lyrics earlier (negative) or later; 0 resets. Remembered per song. */
async function nudge(delta: number | 'reset'): Promise<void> {
  const id = current?.track?.id
  if (!id) return
  const next = delta === 'reset' ? 0 : Math.max(-10_000, Math.min(10_000, offsetFor(id) + delta))
  const updated = { ...offsets }
  delete updated[id]
  if (next !== 0) updated[id] = next
  // Keep the newest 300 songs.
  offsets = Object.fromEntries(Object.entries(updated).slice(-300))
  lineIndex = -2
  renderOffset()
  try {
    await orca.storage.set('lyricsOffsets', offsets)
  } catch {
    // The nudge still applies until the panel closes.
  }
}

/** Takes an exact reading from the Spotify app when it plays on this Mac. */
async function pollPosition(): Promise<void> {
  const track = current?.track
  if (!showLyrics || lyrics?.kind !== 'synced' || !track || !current?.device?.isThisMac) return
  const local = await orca.plugin.request('player.position').catch(() => null)
  if (!local || local.trackId !== current?.track?.id) return
  syncClock(local.trackId, local.positionMs, local.sampledAt, local.playing, true)
}

async function setShowLyrics(value: boolean): Promise<void> {
  showLyrics = value
  renderLyrics()
  try {
    await orca.settings.set('showLyrics', value)
  } catch {
    // Still toggles for this session if the setting cannot be saved.
  }
}

async function showArt(url: string | null): Promise<void> {
  if (url === artUrl) return
  artUrl = url
  if (!url) {
    el.art.classList.remove('shown')
    app.classList.remove('tinted')
    return
  }
  try {
    const { dataUrl } = await orca.plugin.request('art.get', { url })
    if (artUrl !== url) return
    el.art.style.backgroundImage = `url("${dataUrl}")`
    el.art.classList.add('shown')
    tintFrom(dataUrl)
  } catch {
    if (artUrl === url) el.art.classList.remove('shown')
  }
}

/** Takes the karaoke color from the album art: its most vivid pixel, or none for grey art. */
function tintFrom(dataUrl: string): void {
  const image = new Image()
  image.onload = () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 24
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(image, 0, 0, 24, 24)
    const pixels = context.getImageData(0, 0, 24, 24).data
    waveColors = paletteFrom(pixels)
    let best = { score: 0, h: 0, s: 0 }
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255]
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const chroma = max - min
      if (max < 0.25 || chroma === 0) continue
      const saturation = chroma / max
      const score = saturation * max
      if (score <= best.score) continue
      const hue =
        max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
      best = { score, h: Math.round(hue * 60), s: saturation }
    }
    const tinted = best.s > 0.3
    app.classList.toggle('tinted', tinted)
    if (tinted) {
      app.style.setProperty('--k-h', String(best.h))
      app.style.setProperty('--k-s', `${Math.round(Math.min(0.9, Math.max(0.55, best.s)) * 100)}%`)
    }
  }
  image.src = dataUrl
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
  // Spin or stop right away, from where the song is now; the worker's answer corrects it.
  if (action === 'play' || action === 'pause') {
    render({ ...current, playing: action === 'play', progressMs: readClock(), sampledAt: Date.now() })
  }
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
el.lyricsToggle.addEventListener('click', () => void setShowLyrics(!showLyrics))
$('lyrics-earlier').addEventListener('click', () => void nudge(-OFFSET_STEP))
$('lyrics-later').addEventListener('click', () => void nudge(OFFSET_STEP))
el.lyricsOffset.addEventListener('click', () => void nudge('reset'))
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
orca.plugin.on('audio.levels', ({ b }) => feedWave(wave, b, Date.now()))
orca.plugin.on('audio.status', (status) => showWaveStatus(status))

// Poll only while the panel is visible: Spotify has no push API for playback.
let timer: ReturnType<typeof setInterval> | undefined
let positionTimer: ReturnType<typeof setInterval> | undefined
let frame = 0
function animate(): void {
  tick()
  paintWave(Date.now())
  frame = requestAnimationFrame(animate)
}
function schedule(): void {
  clearInterval(timer)
  clearInterval(positionTimer)
  cancelAnimationFrame(frame)
  if (document.visibilityState !== 'visible') return
  timer = setInterval(() => void refresh(), POLL_MS)
  positionTimer = setInterval(() => void pollPosition(), 1500)
  // Every frame, so the karaoke fill moves smoothly with the singer.
  frame = requestAnimationFrame(animate)
}

void orca.storage.get('lyricsOffsets').then((value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    offsets = Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    )
    lineIndex = -2
    renderOffset()
  }
})

void orca.settings.get('showWave').then((value) => {
  if (typeof value === 'boolean') showWave = value
  void keepWave()
})

void orca.settings.get('showLyrics').then((value) => {
  if (typeof value === 'boolean' && value !== showLyrics) {
    showLyrics = value
    renderLyrics()
  }
})
orca.settings.onDidChange(({ key }) => {
  if (key === 'showWave') {
    void orca.settings.get('showWave').then((value) => {
      showWave = value !== false
      showWaveStatus(waveStatus)
      void keepWave()
    })
    return
  }
  if (key !== 'showLyrics') return
  void orca.settings.get('showLyrics').then((value) => {
    if (typeof value === 'boolean' && value !== showLyrics) {
      showLyrics = value
      renderLyrics()
    }
  })
})
document.addEventListener('visibilitychange', () => {
  schedule()
  if (document.visibilityState === 'visible') void refresh()
})
schedule()
void refresh()
