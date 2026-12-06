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
  phone: '<path d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 3v13h8V5zm3 14.5a1 1 0 1 0 2 0 1 1 0 0 0-2 0z"/>',
  tv: '<path d="M3 5h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7v1.5h3V21H7v-1.5h3V18H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v9h16V7z"/>',
  box: '<path d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm5 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zm0 2.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/>',
  headphones: '<path d="M12 3a9 9 0 0 0-9 9v6a3 3 0 0 0 3 3h2v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h2a3 3 0 0 0 3-3v-6a9 9 0 0 0-9-9z"/>',
  airplay: '<path d="M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-3.2l-1.7-2H20V6H4v9h2.9l-1.7 2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm9 9 6 7H6z"/>',
  bluetooth: '<path d="M11 2h1l5.5 5.5L13.4 12l4.1 4.5L12 22h-1v-7.6l-4.3 4.3-1.4-1.4L10.6 12 5.3 6.7l1.4-1.4L11 9.6zm2 2.4v5.2l2.6-2.6zm0 10v5.2l2.6-2.6z"/>',
  check: '<path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.1 8.4 18.7 7z"/>',
  expand: '<path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z"/>',
  collapse: '<path d="M8 4h2v6H4V8h4zm6 0h2v4h4v2h-6zM4 14h6v6H8v-4H4zm10 0h6v2h-4v4h-2z"/>',
  quieter: '<path d="M6 9h4l5-4v14l-5-4H6zM17 8.5a5 5 0 0 1 0 7l-1.4-1.4a3 3 0 0 0 0-4.2z"/>',
  chevron: '<path d="M7 10l5 5 5-5z"/>',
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

/* The turntable, lit from the top left: a lacquered walnut deck, an aluminium platter, the
   record on it and a tonearm. */
.stage {
  position: relative; width: min(100%, 320px); aspect-ratio: 1; border-radius: 14px; overflow: hidden;
  background:
    linear-gradient(135deg, rgba(255,240,220,.16), transparent 38%, transparent 70%, rgba(0,0,0,.28)),
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='480' height='480'%3E%3Cfilter id='a'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.0035 0.09' numOctaves='4' seed='11'/%3E%3CfeColorMatrix values='0 0 0 0 .05 0 0 0 0 .025 0 0 0 0 .01 2.2 0 0 0 -0.95'/%3E%3C/filter%3E%3Cfilter id='b'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.012 0.6' numOctaves='2' seed='3'/%3E%3CfeColorMatrix values='0 0 0 0 .9 0 0 0 0 .62 0 0 0 0 .38 1.4 0 0 0 -0.72'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' fill='%234a2d1a'/%3E%3Crect width='100%25' height='100%25' filter='url%28%23a%29'/%3E%3Crect width='100%25' height='100%25' filter='url%28%23b%29' opacity='.35'/%3E%3C/svg%3E") center / cover, #4a2d1a;
  box-shadow:
    0 18px 34px -8px rgba(0,0,0,.6), 0 3px 6px rgba(0,0,0,.35),
    inset 1.5px 1.5px 0 rgba(255,235,210,.28), inset -1.5px -1.5px 0 rgba(0,0,0,.45),
    inset 0 0 0 4px rgba(0,0,0,.08);
}
/* The music wave glows on the deck, around the platter. */
.wave { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.wave-note { margin-top: -6px; max-width: 280px; text-align: center; font-size: 11px; color: var(--orca-muted-foreground); }
.wave-note:empty { display: none; }
.platter, .disc, .sheen { position: absolute; border-radius: 50%; }
.platter {
  /* Machined aluminium with a row of strobe dots on its edge; the dots turn with it. */
  inset: 12%;
  background:
    radial-gradient(circle, transparent 0 94.2%, #2a2c30 94.2% 95%, transparent 95% 98.6%, rgba(0,0,0,.5) 98.6%),
    repeating-conic-gradient(#f2f3f5 0 .9deg, #3a3d42 .9deg 1.8deg);
  box-shadow: 3px 6px 14px rgba(0,0,0,.55), 0 0 0 1px rgba(0,0,0,.5);
}
.platter::after {
  /* The light on the brushed metal stays still while the platter turns. */
  content: ''; position: absolute; inset: 0; border-radius: 50%;
  background: conic-gradient(from 0deg, rgba(255,255,255,.35), rgba(0,0,0,.35) 25%, rgba(255,255,255,.3) 50%, rgba(0,0,0,.4) 75%, rgba(255,255,255,.35));
  -webkit-mask: radial-gradient(circle, transparent 0 94%, #000 94.5%);
          mask: radial-gradient(circle, transparent 0 94%, #000 94.5%);
}
.platter, .disc { animation: spin 24s linear infinite; animation-play-state: paused; }
.playing .platter, .playing .disc { animation-play-state: running; }
@media (prefers-reduced-motion: reduce) { .platter, .disc { animation-duration: 60s; } }
@keyframes spin { to { transform: rotate(360deg); } }
.disc {
  /* The record: black vinyl with fine grooves, the glossy gaps between tracks, the smooth
     lead-in at the edge and the run-out near the label. */
  inset: 14%;
  background:
    radial-gradient(circle, transparent 0 35%, #050505 35% 40%, transparent 40%),
    radial-gradient(circle, transparent 0 51.5%, #040404 51.5% 52.6%, transparent 52.6% 64.5%,
      #040404 64.5% 65.6%, transparent 65.6% 78.5%, #040404 78.5% 79.6%, transparent 79.6% 95.5%,
      #0c0c0d 95.5% 99%, #1d1d1f 99%),
    repeating-radial-gradient(circle, #121214 0 .6px, #070708 .6px 1.3px, #0f0f11 1.3px 1.9px);
  box-shadow: 1px 2px 4px rgba(0,0,0,.6);
}
/* The center label is the album art. */
.label {
  position: absolute; inset: 32%; border-radius: 50%; overflow: hidden;
  background: radial-gradient(circle, #f1e6cf, #d9c7a3);
  box-shadow: 0 0 0 1px rgba(0,0,0,.6), inset 0 0 0 1.5px rgba(0,0,0,.18);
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
/* Light falling on the vinyl: two soft streaks across the grooves and a lit edge, which stay
   still while the record turns underneath. */
.sheen {
  inset: 14%; pointer-events: none;
  background:
    radial-gradient(circle, transparent 0 98.4%, rgba(255,255,255,.12) 99%, transparent 100%),
    conic-gradient(from -50deg,
      transparent 0 2%, rgba(255,250,240,.07) 5%, rgba(255,250,240,.2) 8.5%, rgba(255,250,240,.07) 12%, transparent 16% 50%,
      rgba(220,230,255,.05) 53%, rgba(220,230,255,.14) 57.5%, rgba(220,230,255,.05) 62%, transparent 66%);
  -webkit-mask: radial-gradient(circle, transparent 0 18.3%, rgba(0,0,0,.5) 19%, #000 40%, #000);
          mask: radial-gradient(circle, transparent 0 18.3%, rgba(0,0,0,.5) 19%, #000 40%, #000);
}
.label-gloss {
  position: absolute; inset: 37.04%; border-radius: 50%; pointer-events: none;
  background: linear-gradient(135deg, rgba(255,255,255,.22), transparent 45%, rgba(0,0,0,.15));
}
.spindle {
  position: absolute; left: 50%; top: 50%; width: 3.2%; height: 3.2%; transform: translate(-50%, -50%);
  border-radius: 50%; background: radial-gradient(circle at 35% 35%, #fff, #9aa0a6 60%, #4b5056);
  box-shadow: 1px 1.5px 2px rgba(0,0,0,.6);
}
/* The deck: the tonearm, its base and the stylus light are drawn in one SVG. */
.deck { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.deck .arm {
  transform-box: view-box; transform-origin: 86px 14px; transform: rotate(var(--arm, -6deg));
  transition: transform 1.4s cubic-bezier(.3,.7,.3,1), filter 1.4s ease;
  filter: drop-shadow(3px 4.5px 2px rgba(0,0,0,.5));
}
/* Lowered onto the record, the arm sits closer to its shadow. */
.playing .deck .arm { filter: drop-shadow(1.4px 2px 1px rgba(0,0,0,.6)); }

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

/* The volume of the device playing: quieter, a slider, louder, and the level. */
.volume { display: flex; align-items: center; gap: 6px; width: min(100%, 240px); margin-top: -4px; }
.volume[hidden] { display: none; }
.vol-step {
  display: grid; place-items: center; flex: none; width: 26px; height: 26px; padding: 0; border-radius: 50%;
  border: 1px solid transparent; background: none; color: var(--orca-muted-foreground);
}
.vol-step:hover { color: var(--orca-foreground); border-color: var(--orca-border); }
.vol-step:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 2px; }
.vol-step svg { width: 16px; height: 16px; fill: currentColor; }
.volume input {
  flex: 1; min-width: 0; height: 18px; margin: 0; background: none; cursor: pointer;
  -webkit-appearance: none; appearance: none;
}
.volume input::-webkit-slider-runnable-track {
  height: 4px; border-radius: 2px;
  background: linear-gradient(90deg, var(--orca-foreground) var(--v, 50%), var(--orca-border) var(--v, 50%));
}
.volume input::-webkit-slider-thumb {
  -webkit-appearance: none; width: 12px; height: 12px; margin-top: -4px; border-radius: 50%;
  background: var(--orca-foreground); box-shadow: 0 1px 3px rgba(0,0,0,.5);
}
.volume input::-moz-range-track { height: 4px; border-radius: 2px; background: var(--orca-border); }
.volume input::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--orca-foreground); }
.volume input::-moz-range-thumb { width: 12px; height: 12px; border: 0; border-radius: 50%; background: var(--orca-foreground); }
.volume input:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 2px; border-radius: 4px; }
.vol-value {
  flex: none; width: 34px; text-align: right; font-size: 11px; font-variant-numeric: tabular-nums;
  color: var(--orca-muted-foreground);
}

/* Where the music plays: a button that opens the list of Spotify devices. */
.device-wrap { position: relative; display: flex; justify-content: center; max-width: 100%; margin-top: -8px; }
.device-wrap[hidden] { display: none; }
.device {
  display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 2px 6px 2px 8px;
  border: 1px solid transparent; border-radius: 999px; background: none;
  font-size: 11px; color: var(--orca-muted-foreground);
}
.device:not(:disabled):hover, .device[aria-expanded="true"] { border-color: var(--orca-border); color: var(--orca-foreground); }
.device svg { width: 13px; height: 13px; flex: none; fill: currentColor; }
.device .chevron { width: 14px; height: 14px; margin-left: -2px; }
.device span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.device.here { color: var(--orca-foreground); }
.devices {
  position: absolute; top: calc(100% + 6px); left: 50%; transform: translateX(-50%); z-index: 10;
  width: max-content; min-width: 220px; max-width: min(300px, calc(100vw - 32px)); padding: 4px;
  border: 1px solid var(--orca-border); border-radius: var(--orca-radius, 8px);
  background: var(--orca-popover, var(--orca-card)); color: var(--orca-popover-foreground, var(--orca-card-foreground));
  box-shadow: 0 10px 28px rgba(0,0,0,.35);
}
.devices[hidden] { display: none; }
.devices { max-height: min(440px, 70vh); overflow-y: auto; }
.devices .head + .head, .devices .section + .head { margin-top: 4px; border-top: 1px solid var(--orca-border); padding-top: 9px; }
.devices .more { color: var(--orca-muted-foreground); font-size: 12px; }
.devices .more > svg { width: 16px; height: 16px; }
.devices .head { padding: 6px 8px 4px; font-size: 10.5px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--orca-muted-foreground); }
.devices .note { padding: 6px 8px 8px; font-size: 12px; color: var(--orca-muted-foreground); }
.devices button {
  display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 8px; border: 0; border-radius: 6px;
  background: none; text-align: left;
}
.devices button:hover, .devices button:focus-visible { background: var(--orca-accent, var(--orca-secondary)); outline: none; }
.devices button > svg { width: 18px; height: 18px; flex: none; fill: currentColor; opacity: .8; }
.devices .name { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.devices .name b { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.devices .name small { font-size: 11px; color: var(--orca-muted-foreground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.devices .on { color: #1ed760; }
.devices .on .name small { color: #1ed760; }
.devices .tick { width: 16px; height: 16px; flex: none; fill: #1ed760; }
html.light .devices .on, html.light .devices .on .name small { color: #12813a; }
html.light .devices .tick { fill: #12813a; }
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

/* Full screen: the turntable large on the left; the song, controls, lyrics and recent artists on
   the right; the album cover, blurred, behind everything. Always dark, whatever Orca's theme. */
.fs {
  position: absolute; top: 10px; right: 10px; z-index: 5; display: grid; place-items: center;
  width: 28px; height: 28px; padding: 0; border-radius: 7px; border: 1px solid transparent;
  background: none; color: var(--orca-muted-foreground);
}
.fs:hover { color: var(--orca-foreground); border-color: var(--orca-border); }
.fs:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 2px; }
.fs svg { width: 16px; height: 16px; fill: currentColor; }
.fs[hidden] { display: none; }
.backdrop { display: none; }
.app > .title { padding: 0 30px; }
.app.full > .title { padding: 0; }
.app { position: relative; }
.app.full {
  --orca-foreground: #f4f4f5; --orca-muted-foreground: rgba(255,255,255,.62); --orca-border: rgba(255,255,255,.16);
  --orca-secondary: rgba(255,255,255,.1); --orca-secondary-foreground: #fff; --orca-primary: #fff;
  --orca-primary-foreground: #111; --orca-card: rgba(20,20,24,.92); --orca-popover: rgba(24,24,28,.96);
  --orca-popover-foreground: #f4f4f5; --orca-accent: rgba(255,255,255,.1); --orca-muted: rgba(255,255,255,.08);
  --karaoke: #fff;
  position: fixed; inset: 0; overflow: hidden; color: var(--orca-foreground); background: #050506;
  display: flex; flex-direction: row; align-items: center; justify-content: center; gap: 6vw; padding: 4vh 5vw;
}
.app.full.tinted { --karaoke: hsl(var(--k-h) var(--k-s) 72%); }
.app.full > .stage { flex: none; width: min(84vh, 48vw); margin: 0; }
.side { display: contents; }
.app.full > .side {
  display: flex; flex-direction: column; align-items: center; gap: 12px;
  width: min(460px, 34vw); max-height: 92vh; overflow-y: auto; scrollbar-width: none;
}
.app.full > .backdrop {
  display: block; position: absolute; inset: -10%; z-index: 0; pointer-events: none;
  background: center / cover no-repeat; filter: blur(60px) saturate(1.6) brightness(.5);
}
.app.full > .stage, .app.full > .side { position: relative; z-index: 1; }
.app.full > .fs { position: fixed; top: 18px; right: 18px; z-index: 2; }
.app.full .title { font-size: clamp(20px, 2.4vw, 34px); -webkit-line-clamp: 3; }
.app.full .artist { font-size: clamp(14px, 1.5vw, 20px); margin-top: -6px; }
.app.full .device { font-size: 13px; }
.app.full .controls { gap: 22px; margin: 6px 0; }
.app.full .volume { width: min(100%, 320px); gap: 10px; }
.app.full .vol-value { font-size: 13px; width: 40px; }
.app.full .ctrl { width: 48px; height: 48px; }
.app.full .ctrl.main { width: 66px; height: 66px; }
.app.full .ctrl svg { width: 22px; height: 22px; }
.app.full .ctrl.main svg { width: 28px; height: 28px; }
.app.full .lyrics, .app.full .shelf { max-width: none; width: 100%; }
.app.full .lyrics-body { max-height: 26vh; padding: 24px 6px; }
.app.full .crates { grid-template-columns: repeat(4, minmax(0, 84px)); justify-content: space-between; }
.app.full #disconnect, .app.full #auth-url { display: none; }
.app.full .lyrics-body p { font-size: 16px; }
.app.full .lyrics-body p.current { font-size: 22px; }
.app.full .message, .app.full .wave-note { max-width: 420px; }
.lyrics-body p.current .w {
  background: linear-gradient(90deg, var(--karaoke) calc(var(--p, 0%) - 3%), var(--karaoke-dim) calc(var(--p, 0%) + 3%));
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.lyrics-body .plain { white-space: pre-line; color: var(--orca-foreground); font-size: 12.5px; line-height: 1.5; }
.lyrics-body .note { color: var(--orca-muted-foreground); font-size: 12px; }
.lyrics-credit { margin-top: 2px; text-align: center; font-size: 10px; color: var(--orca-muted-foreground); opacity: .7; }
.lyrics-credit[hidden] { display: none; }
/* Recent artists: a shelf of small records, the artist's photo on each label. */
.shelf { width: 100%; max-width: 320px; border-top: 1px solid var(--orca-border); padding-top: 10px; }
.shelf[hidden] { display: none; }
.shelf-head {
  font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase;
  color: var(--orca-muted-foreground);
}
.crates { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px 10px; margin-top: 10px; }
.crate {
  display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 0; padding: 0;
  border: 0; background: none; color: inherit; text-align: center;
}
.crate:disabled { opacity: 1; }
.crate:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 3px; border-radius: 8px; }
.mini { position: relative; width: 100%; aspect-ratio: 1; }
.mini-disc {
  position: absolute; inset: 0; border-radius: 50%;
  background:
    radial-gradient(circle, transparent 0 62%, rgba(255,255,255,.06) 62% 63.5%, transparent 63.5% 80%,
      rgba(255,255,255,.06) 80% 81.5%, transparent 81.5% 96%, #1e1e20 97%),
    repeating-radial-gradient(circle, #141416 0 .7px, #08080a .7px 1.6px);
  box-shadow: 1px 3px 6px rgba(0,0,0,.45), 0 0 0 1px rgba(0,0,0,.5);
}
.mini-label {
  position: absolute; inset: 26%; border-radius: 50%; overflow: hidden;
  background: radial-gradient(circle, #f1e6cf, #d9c7a3) center / cover no-repeat;
  box-shadow: 0 0 0 1px rgba(0,0,0,.55);
}
.mini-label::after {
  /* The spindle hole. */
  content: ''; position: absolute; left: 50%; top: 50%; width: 14%; height: 14%; transform: translate(-50%, -50%);
  border-radius: 50%; background: #0b0b0c; box-shadow: inset 0 1px 1px rgba(255,255,255,.25);
}
.mini-sheen {
  position: absolute; inset: 0; border-radius: 50%; pointer-events: none;
  background: conic-gradient(from -50deg, transparent 0 3%, rgba(255,255,255,.16) 8%, transparent 14% 50%,
    rgba(255,255,255,.1) 57%, transparent 63%);
  -webkit-mask: radial-gradient(circle, transparent 0 24%, #000 25%);
          mask: radial-gradient(circle, transparent 0 24%, #000 25%);
}
.crate:not(:disabled):hover .mini { transform: translateY(-2px); }
.mini { transition: transform .2s ease; }
.crate.now .mini::after {
  /* The artist playing now gets a ring in the karaoke color. */
  content: ''; position: absolute; inset: -3px; border-radius: 50%; border: 2px solid var(--karaoke);
}
.crate-name {
  width: 100%; font-size: 11px; line-height: 1.25; color: var(--orca-foreground);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.shelf .note { margin-top: 8px; text-align: center; font-size: 12px; color: var(--orca-muted-foreground); }
.shelf .note:empty { display: none; }
.shelf .btn { display: block; margin: 8px auto 0; }
.shelf .btn[hidden] { display: none; }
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
  <div class="backdrop" id="backdrop"></div>
  <button class="fs" id="fs" title="Open in a full screen window (F)" aria-label="Open in a full screen window"></button>
  <div class="title" id="title"></div>
  <div class="artist" id="artist"></div>
  <div class="device-wrap" id="device-wrap" hidden>
    <button class="device" id="device" aria-haspopup="menu" aria-expanded="false"></button>
    <div class="devices" id="devices" role="menu" aria-label="Play on" hidden></div>
  </div>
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
    <div class="label-gloss"></div>
    <svg class="deck" viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id="metal" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stop-color="#fbfbfc"/><stop offset=".45" stop-color="#a9afb6"/><stop offset=".7" stop-color="#e3e6e9"/><stop offset="1" stop-color="#8c939a"/>
        </linearGradient>
        <linearGradient id="tube" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stop-color="#7b8189"/><stop offset=".35" stop-color="#f6f7f8"/><stop offset=".6" stop-color="#c3c8cd"/><stop offset="1" stop-color="#6c727a"/>
        </linearGradient>
        <linearGradient id="weight" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stop-color="#2a2b2e"/><stop offset=".4" stop-color="#8d9096"/><stop offset=".55" stop-color="#5b5e63"/><stop offset="1" stop-color="#1e1f22"/>
        </linearGradient>
        <radialGradient id="base" cx=".35" cy=".3" r=".8">
          <stop offset="0" stop-color="#3b3d42"/><stop offset="1" stop-color="#111214"/>
        </radialGradient>
        <radialGradient id="chrome" cx=".35" cy=".3" r=".75">
          <stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#a3a9b0"/><stop offset="1" stop-color="#50555b"/>
        </radialGradient>
        <pattern id="ridges" width=".7" height="10" patternUnits="userSpaceOnUse">
          <rect width=".35" height="10" fill="rgba(0,0,0,.35)"/>
        </pattern>
      </defs>
      <!-- The stylus light in the front left corner. -->
      <circle cx="7.5" cy="7.5" r="3.4" fill="#141416"/>
      <circle cx="7.5" cy="7.5" r="2.5" fill="url(#chrome)"/>
      <circle cx="7.5" cy="7.5" r="1" fill="#2c2e32"/>
      <!-- The tonearm base, the anti-skate dial, the cue lever and the arm rest. -->
      <circle cx="86" cy="14" r="9" fill="rgba(0,0,0,.35)" transform="translate(1.2 1.6)"/>
      <circle cx="86" cy="14" r="9" fill="url(#base)"/>
      <circle cx="86" cy="14" r="9" fill="none" stroke="rgba(255,255,255,.16)" stroke-width=".5"/>
      <circle cx="86" cy="14" r="6.2" fill="none" stroke="rgba(0,0,0,.6)" stroke-width=".6"/>
      <circle cx="95" cy="25.5" r="2.4" fill="#141416"/>
      <circle cx="95" cy="25.5" r="1.8" fill="url(#chrome)"/>
      <path d="M95 24 V25.5" stroke="#26282c" stroke-width=".45" stroke-linecap="round"/>
      <rect x="93.6" y="31" width="2.8" height="8" rx="1" fill="#141416"/>
      <path d="M95 34.5 L91.5 33.4" stroke="url(#metal)" stroke-width="1.1" stroke-linecap="round"/>
      <circle cx="91.3" cy="33.3" r=".9" fill="#1a1b1d"/>
      <rect x="91.3" y="54.6" width="3.2" height="3.8" rx=".8" fill="#141416"/>
      <path d="M91.6 55.2 Q92.9 53.6 94.2 55.2" fill="none" stroke="url(#metal)" stroke-width=".55"/>
      <g class="arm" id="arm">
        <!-- Counterweight with ridges, behind the pivot. -->
        <rect x="85.3" y="5" width="1.4" height="6" fill="url(#tube)"/>
        <rect x="82.6" y=".6" width="6.8" height="6.4" rx="1.1" fill="url(#weight)"/>
        <rect x="82.6" y=".6" width="6.8" height="6.4" rx="1.1" fill="url(#ridges)"/>
        <rect x="82.6" y="5.6" width="6.8" height="1" fill="#141416"/>
        <!-- The S-shaped arm tube. -->
        <path d="M86 15 L86 34 C86 44 89 49 88.4 57 C87.9 63 84.6 66 84 69" fill="none" stroke="#5d636a" stroke-width="2" stroke-linecap="round"/>
        <path d="M86 15 L86 34 C86 44 89 49 88.4 57 C87.9 63 84.6 66 84 69" fill="none" stroke="url(#tube)" stroke-width="1.55" stroke-linecap="round"/>
        <path d="M85.6 16 L85.6 34 C85.6 44 88.6 49 88 57" fill="none" stroke="rgba(255,255,255,.7)" stroke-width=".35" stroke-linecap="round"/>
        <!-- The gimbal at the pivot. -->
        <circle cx="86" cy="14" r="4" fill="url(#chrome)"/>
        <circle cx="86" cy="14" r="4" fill="none" stroke="rgba(0,0,0,.45)" stroke-width=".35"/>
        <circle cx="86" cy="14" r="1.8" fill="#26282c"/>
        <circle cx="85.5" cy="13.5" r=".6" fill="rgba(255,255,255,.5)"/>
        <!-- The headshell, its finger lift and the cartridge. -->
        <path d="M84 69 L84.6 70" stroke="url(#tube)" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M80.2 68 L86.6 69.8 L84.9 77.4 L78.6 75.6 Z" fill="#1b1c1f" stroke="#7d838a" stroke-width=".35" stroke-linejoin="round"/>
        <path d="M86.4 71 Q88.6 70.9 90.2 72.6" fill="none" stroke="url(#tube)" stroke-width=".8" stroke-linecap="round"/>
        <path d="M80.9 70.2 L85.2 71.4 L84.1 76.1 L79.8 74.9 Z" fill="#0d0d0f"/>
        <path d="M80.9 70.2 L85.2 71.4 L85 72.3 L80.7 71.1 Z" fill="#c62828"/>
        <circle cx="81.7" cy="74.3" r=".35" fill="#c9ced3"/>
      </g>
    </svg>
    <div class="spindle"></div>
  </div>
  <div class="wave-note" id="wave-note"></div>
  <div class="controls">
    <button class="ctrl" id="previous" aria-label="Previous">${svg(icons.previous)}</button>
    <button class="ctrl main" id="toggle" aria-label="Play">${svg(icons.play)}</button>
    <button class="ctrl" id="next" aria-label="Next">${svg(icons.next)}</button>
  </div>
  <div class="volume" id="volume" hidden>
    <button class="vol-step" id="volume-down" title="Volume down 10%" aria-label="Volume down">${svg(icons.quieter)}</button>
    <input type="range" id="volume-level" min="0" max="100" step="1" aria-label="Volume" />
    <button class="vol-step" id="volume-up" title="Volume up 10%" aria-label="Volume up">${svg(icons.speaker)}</button>
    <span class="vol-value" id="volume-value"></span>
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
  <section class="shelf" id="shelf" hidden>
    <div class="shelf-head">Recent artists</div>
    <div class="crates" id="crates"></div>
    <div class="note" id="shelf-note"></div>
    <button class="btn" id="shelf-reconnect" hidden>Reconnect Spotify</button>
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
  device: $<HTMLButtonElement>('device'),
  deviceWrap: $('device-wrap'),
  devices: $('devices'),
  toMac: $<HTMLButtonElement>('to-mac'),
  stage: $('stage'),
  backdrop: $('backdrop'),
  fs: $<HTMLButtonElement>('fs'),
  arm: document.getElementById('arm') as unknown as SVGGElement,
  wave: $<HTMLCanvasElement>('wave'),
  waveNote: $('wave-note'),
  art: $('art'),
  previous: $<HTMLButtonElement>('previous'),
  toggle: $<HTMLButtonElement>('toggle'),
  next: $<HTMLButtonElement>('next'),
  volume: $('volume'),
  volumeDown: $<HTMLButtonElement>('volume-down'),
  volumeUp: $<HTMLButtonElement>('volume-up'),
  volumeLevel: $<HTMLInputElement>('volume-level'),
  volumeValue: $('volume-value'),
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
  shelf: $('shelf'),
  crates: $('crates'),
  shelfNote: $('shelf-note'),
  shelfReconnect: $<HTMLButtonElement>('shelf-reconnect'),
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
  const angle = playing ? 8 + progress * 16 : REST_ANGLE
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
  el.deviceWrap.hidden = !connected
  el.device.classList.toggle('here', !!device?.isThisMac)
  el.device.disabled = busy
  // On this Mac, name the output it plays through when it is not the built-in speakers.
  const output = device?.isThisMac && device.output && device.output.kind !== 'builtin' ? device.output : null
  const icon = output ? outputIcon(output.kind, output.name) : device ? deviceIcon(device.type) : icons.speaker
  el.device.innerHTML = `${svg(icon)}<span></span><svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">${icons.chevron}</svg>`
  const label = el.device.querySelector('span')
  if (label) {
    label.textContent = !device
      ? 'Choose where to play'
      : output
        ? `Playing on ${output.name}`
        : device.isThisMac
          ? 'Playing on this Mac'
          : `Playing on ${device.name}`
  }
  el.device.title = output ? `Spotify on this Mac, through ${output.name}` : ''
  el.device.setAttribute('aria-label', `${label?.textContent ?? ''}. Change device`)
  el.toMac.hidden = !connected || !!device?.isThisMac
  el.toMac.disabled = busy

  // Some speakers and TVs do not let Spotify change their volume: no slider for those.
  const volume = typeof device?.volume === 'number' ? device.volume : null
  el.volume.hidden = volume === null
  // While the person moves the slider it keeps their level, not the one Spotify still reports.
  if (volume !== null && !volumeMoving()) showVolume(volume)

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
  renderShelf()
}

// The shelf of recent artists: loaded when the panel connects and again after each song change,
// since Spotify adds a song to the history once it has played for a while.
let shelfFor: string | null = null
let shelfArtists: RecentArtist[] = []
// When to look again: the history grows as songs play, and the person may reconnect.
let shelfRetryAt = Number.POSITIVE_INFINITY
const artImages = new Map<string, Promise<string | null>>()

function artImage(url: string): Promise<string | null> {
  let image = artImages.get(url)
  if (!image) {
    image = orca.plugin.request('art.get', { url }).then(
      ({ dataUrl }) => dataUrl,
      () => null
    )
    artImages.set(url, image)
  }
  return image
}

function renderShelf(): void {
  const connected = current?.connection === 'connected'
  if (!connected) {
    el.shelf.hidden = true
    shelfFor = null
    return
  }
  const key = current?.track?.id ?? ''
  if (shelfFor !== key || Date.now() > shelfRetryAt) {
    shelfFor = key
    shelfRetryAt = Number.POSITIVE_INFINITY
    void loadShelf()
  } else markPlaying()
}

async function loadShelf(): Promise<void> {
  let answer: { artists: RecentArtist[]; needsReconnect?: boolean }
  try {
    answer = await orca.plugin.request('artists.recent')
  } catch {
    // Keep what the shelf shows and try again in a while.
    shelfRetryAt = Date.now() + 30_000
    return
  }
  el.shelfReconnect.hidden = !answer.needsReconnect
  // Spotify adds a song to the history a while after it plays, so look again now and then.
  shelfRetryAt = Date.now() + (answer.needsReconnect ? 10_000 : 30_000)
  el.shelfNote.textContent = answer.needsReconnect
    ? 'Reconnect Spotify once to show the artists you played last.'
    : answer.artists.length === 0
      ? 'Artists you play show up here.'
      : ''
  el.shelf.hidden = false
  if (answer.artists.map((artist) => artist.id).join() === shelfArtists.map((artist) => artist.id).join()) {
    markPlaying()
    return
  }
  shelfArtists = answer.artists
  el.crates.replaceChildren(
    ...answer.artists.map((artist) => {
      const crate = document.createElement('button')
      crate.className = 'crate'
      crate.dataset.name = artist.name
      crate.title = `Play ${artist.name}`
      crate.setAttribute('aria-label', `Play ${artist.name}`)
      crate.innerHTML =
        '<span class="mini"><span class="mini-disc"><span class="mini-label"></span></span><span class="mini-sheen"></span></span><span class="crate-name"></span>'
      const name = crate.querySelector('.crate-name')
      if (name) name.textContent = artist.name
      const label = crate.querySelector<HTMLElement>('.mini-label')
      if (artist.imageUrl && label) {
        void artImage(artist.imageUrl).then((dataUrl) => {
          if (dataUrl) label.style.backgroundImage = `url("${dataUrl}")`
        })
      }
      crate.addEventListener('click', () => void playArtist(artist))
      return crate
    })
  )
  markPlaying()
}

/** Rings the record of the artist playing now. */
function markPlaying(): void {
  const playing = current?.playing ? (current.track?.artists ?? '').split(', ')[0] : ''
  for (const crate of Array.from(el.crates.querySelectorAll<HTMLButtonElement>('.crate'))) {
    crate.classList.toggle('now', !!playing && crate.dataset.name === playing)
    crate.disabled = busy
  }
}

async function playArtist(artist: RecentArtist): Promise<void> {
  if (busy || !current) return
  busy = true
  render(current)
  el.message.textContent = `Playing ${artist.name}…`
  try {
    // Starting Spotify on this Mac, when nothing plays anywhere, can take a few seconds.
    const next = await orca.plugin.request('artists.play', { uri: artist.uri }, { timeoutMs: 45_000 })
    busy = false
    render(next)
  } catch (error) {
    busy = false
    fail(error)
    if (current) render(current)
  }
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
    el.backdrop.style.backgroundImage = ''
    app.classList.remove('tinted')
    return
  }
  try {
    const { dataUrl } = await orca.plugin.request('art.get', { url })
    if (artUrl !== url) return
    el.art.style.backgroundImage = `url("${dataUrl}")`
    el.backdrop.style.backgroundImage = `url("${dataUrl}")`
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

// The volume: the slider and its two buttons set the level of the device playing. The level goes
// to the worker shortly after the last move, one request at a time.
const VOLUME_STEP = 10
let volumeWanted: number | null = null
let volumeSending = false
let volumeHeldUntil = 0
let volumeTimer: ReturnType<typeof setTimeout> | undefined

const volumeMoving = () => volumeWanted !== null || volumeSending || Date.now() < volumeHeldUntil

function showVolume(percent: number): void {
  el.volumeLevel.value = String(percent)
  el.volume.style.setProperty('--v', `${percent}%`)
  el.volumeValue.textContent = `${percent}%`
  el.volumeLevel.setAttribute('aria-valuetext', `${percent}%`)
}

function setVolume(level: number): void {
  const percent = Math.min(100, Math.max(0, Math.round(level)))
  showVolume(percent)
  volumeWanted = percent
  volumeHeldUntil = Date.now() + 1500
  clearTimeout(volumeTimer)
  volumeTimer = setTimeout(() => void sendVolume(), 120)
}

async function sendVolume(): Promise<void> {
  if (volumeSending) return
  volumeSending = true
  let answer: PlayerState | null = null
  while (volumeWanted !== null) {
    const percent = volumeWanted
    volumeWanted = null
    try {
      answer = await orca.plugin.request('player.volume', { percent })
    } catch (error) {
      answer = null
      fail(error)
    }
  }
  volumeSending = false
  if (!answer) return
  // A refusal (a device whose volume Spotify cannot change) shows the real level again.
  if (answer.message) volumeHeldUntil = 0
  render(answer)
}

el.volumeLevel.addEventListener('input', () => setVolume(Number(el.volumeLevel.value)))
el.volumeDown.addEventListener('click', () => setVolume(Number(el.volumeLevel.value) - VOLUME_STEP))
el.volumeUp.addEventListener('click', () => setVolume(Number(el.volumeLevel.value) + VOLUME_STEP))

function deviceIcon(type: string): string {
  const kind = type.toLowerCase()
  if (kind === 'computer') return icons.laptop
  if (kind === 'smartphone' || kind === 'tablet') return icons.phone
  if (kind === 'tv' || kind === 'castvideo' || kind === 'stb' || kind === 'gameconsole') return icons.tv
  if (kind === 'speaker' || kind === 'castaudio' || kind === 'avr' || kind === 'audiodongle') return icons.box
  return icons.speaker
}

// The device menu: opens from the "Playing on …" line and lists Spotify's devices.
function closeDevices(focus = false): void {
  if (el.devices.hidden) return
  el.devices.hidden = true
  el.device.setAttribute('aria-expanded', 'false')
  if (focus) el.device.focus()
}

function outputIcon(kind: MacOutput['kind'], name: string): string {
  if (kind === 'builtin') return icons.laptop
  if (kind === 'airplay') return icons.airplay
  if (kind === 'display') return icons.tv
  if (kind === 'bluetooth') return /airpods|buds|head|ear|beats|wh-|qc/i.test(name) ? icons.headphones : icons.box
  return icons.speaker
}

/** One row of the device menu. */
function menuItem(icon: string, name: string, detail: string, on: boolean, choose: () => void): HTMLButtonElement {
  const item = document.createElement('button')
  item.setAttribute('role', 'menuitemradio')
  item.setAttribute('aria-checked', String(on))
  item.className = on ? 'on' : ''
  item.innerHTML = `${svg(icon)}<span class="name"><b></b><small></small></span>${on ? `<svg class="tick" viewBox="0 0 24 24" aria-hidden="true">${icons.check}</svg>` : ''}`
  const [label, small] = [item.querySelector('b'), item.querySelector('small')]
  if (label) label.textContent = name
  if (small) small.textContent = detail
  item.addEventListener('click', choose)
  return item
}

function menuSection(title: string): HTMLElement {
  const head = document.createElement('div')
  head.className = 'head'
  head.textContent = title
  const section = document.createElement('div')
  section.className = 'section'
  section.innerHTML = '<div class="note">Looking…</div>'
  el.devices.append(head, section)
  return section
}

async function openDevices(): Promise<void> {
  if (!el.devices.hidden) return closeDevices()
  el.devices.hidden = false
  el.device.setAttribute('aria-expanded', 'true')
  el.devices.innerHTML = ''
  const connect = menuSection('Spotify devices')
  const sound = menuSection('Sound from this Mac')
  const footer = menuItem(icons.bluetooth, 'Pair a Bluetooth device…', 'Opens Bluetooth settings', false, () => {
    closeDevices(true)
    void orca.plugin.request('output.bluetoothSettings').catch(fail)
  })
  footer.setAttribute('role', 'menuitem')
  footer.removeAttribute('aria-checked')
  footer.classList.add('more')
  el.devices.append(footer)
  const focusFirst = () => {
    if (!el.devices.contains(document.activeElement)) el.devices.querySelector<HTMLButtonElement>('button')?.focus()
  }

  const showConnect = orca.plugin.request('player.devices').then(
    (devices) => {
      connect.innerHTML = ''
      for (const device of devices) {
        const on = device.active || (!!current?.device?.isThisMac && device.isThisMac)
        const detail = on
          ? 'Playing now'
          : device.isThisMac
            ? device.id === 'this-mac' ? 'Opens Spotify' : device.name
            : device.type || 'Spotify Connect'
        connect.append(
          menuItem(deviceIcon(device.type), device.isThisMac ? 'This Mac' : device.name, detail, on, () =>
            void chooseDevice(device, on)
          )
        )
      }
      if (devices.length < 2) {
        const note = document.createElement('div')
        note.className = 'note'
        note.textContent = 'Open Spotify on a phone, speaker or another computer to see it here.'
        connect.append(note)
      }
    },
    (error) => {
      connect.innerHTML = '<div class="note"></div>'
      const note = connect.querySelector('.note')
      if (note) note.textContent = error instanceof Error ? error.message : 'Could not list the devices.'
    }
  )

  const showSound = orca.plugin.request('output.list', undefined, { timeoutMs: 60_000 }).then(
    (outputs) => {
      sound.innerHTML = ''
      const onMac = !!current?.device?.isThisMac
      for (const output of outputs) {
        const on = output.active && onMac
        const detail = on
          ? 'Playing now'
          : output.kind === 'airplay'
            ? 'AirPlay'
            : output.kind === 'bluetooth'
              ? output.connected ? 'Bluetooth' : 'Bluetooth · connects when chosen'
              : output.active
                ? "This Mac's sound output"
                : output.kind === 'builtin' ? 'Built-in' : output.kind === 'display' ? 'Display' : 'Wired'
        sound.append(
          menuItem(outputIcon(output.kind, output.name), output.name, detail, on, () => void chooseOutput(output, on))
        )
      }
      if (outputs.length === 0) sound.innerHTML = '<div class="note">No other sound outputs found.</div>'
    },
    (error) => {
      sound.innerHTML = '<div class="note"></div>'
      const note = sound.querySelector('.note')
      if (note) note.textContent = error instanceof Error ? error.message : 'Could not list the sound outputs.'
    }
  )
  await showConnect
  focusFirst()
  await showSound
}

async function chooseOutput(output: MacOutput, already: boolean): Promise<void> {
  closeDevices(true)
  if (already || busy || !current) return
  busy = true
  render(current)
  el.message.textContent =
    output.kind === 'bluetooth' && !output.connected ? `Connecting ${output.name}…` : `Switching the sound to ${output.name}…`
  try {
    // Connecting a Bluetooth device, or starting Spotify on this Mac, takes a few seconds.
    const next = await orca.plugin.request('output.select', { id: output.id, name: output.name }, { timeoutMs: 60_000 })
    busy = false
    render(next)
  } catch (error) {
    busy = false
    fail(error)
    if (current) render(current)
  }
}

async function chooseDevice(device: DeviceChoice, already: boolean): Promise<void> {
  closeDevices(true)
  if (already || busy || !current) return
  busy = true
  render(current)
  el.message.textContent = `Moving Spotify to ${device.isThisMac ? 'this Mac' : device.name}…`
  try {
    // Starting the Spotify app on this Mac can take a few seconds.
    const next = await orca.plugin.request('player.transfer', { deviceId: device.id }, { timeoutMs: 45_000 })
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
el.shelfReconnect.addEventListener('click', () => void connect())
el.device.addEventListener('click', () => void openDevices())
document.addEventListener('click', (event) => {
  if (!el.deviceWrap.contains(event.target as Node)) closeDevices()
})
el.devices.addEventListener('keydown', (event) => {
  const items = Array.from(el.devices.querySelectorAll<HTMLButtonElement>('button'))
  const at = items.indexOf(document.activeElement as HTMLButtonElement)
  if (event.key === 'Escape') {
    // Only the menu closes, not the full screen window behind it.
    event.stopPropagation()
    closeDevices(true)
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(at + step + items.length) % items.length]?.focus()
  }
})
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
// In full screen everything but the turntable moves into one column beside it.
const side = document.createElement('div')
side.className = 'side'
const sideParts = Array.from(app.children).filter(
  (child) => !child.matches('.stage, .backdrop, .fs')
) as HTMLElement[]
const aboveStage = sideParts.filter((part) => part.compareDocumentPosition(el.stage) & Node.DOCUMENT_POSITION_FOLLOWING)
const belowStage = sideParts.filter((part) => !aboveStage.includes(part))
function layOut(full: boolean): void {
  if (app.classList.contains('full') === full) return
  app.classList.toggle('full', full)
  if (full) {
    side.append(...sideParts)
    app.append(side)
  } else {
    // Back in their places: the title, artist and device line above the turntable, the rest below.
    el.stage.before(...aboveStage)
    el.stage.after(...belowStage)
    side.remove()
  }
}
// In Orca the corner button (or F) opens the turntable in its own full screen window, which the
// worker serves (src/window.ts) with this same code. In that window the button and Esc close it,
// back to Orca.
const inWindow = (window as { turntableWindow?: boolean }).turntableWindow === true
function showFullScreen(): void {
  layOut(inWindow)
  el.fs.innerHTML = svg(inWindow ? icons.collapse : icons.expand)
  const label = inWindow ? 'Close full screen (Esc)' : 'Open in a full screen window (F)'
  el.fs.title = label
  el.fs.setAttribute('aria-label', label.replace(/ \(.*\)$/, ''))
}
async function openWindow(): Promise<void> {
  el.message.textContent = 'Opening the turntable window…'
  try {
    const { opened } = await orca.plugin.request('window.open')
    el.message.textContent =
      opened === 'browser' ? 'The turntable opened in your browser. Press F there for full screen.' : ''
  } catch (error) {
    fail(error)
  }
}
/** Leaves the window: its own full screen first when the page asked for one, else the window. */
function closeWindow(): void {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {})
    return
  }
  window.close()
  // A browser tab the page did not open may refuse to close.
  setTimeout(() => {
    if (!window.closed) el.message.textContent = 'Close this tab (⌘W) to go back to Orca.'
  }, 300)
}
showFullScreen()
el.fs.addEventListener('click', () => (inWindow ? closeWindow() : void openWindow()))
document.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null
  if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input:not([type="range"]), textarea')) return
  // Esc first closes the device menu when it is open.
  if (event.key === 'Escape' && !el.devices.hidden) closeDevices(true)
  else if (inWindow && event.key === 'Escape') {
    event.preventDefault()
    closeWindow()
  } else if (!inWindow && (event.key === 'f' || event.key === 'F')) {
    event.preventDefault()
    void openWindow()
  } else if (inWindow && (event.key === 'f' || event.key === 'F') && document.fullscreenEnabled) {
    // In a plain browser tab, F makes the page full screen.
    event.preventDefault()
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void document.documentElement.requestFullscreen().catch(() => {})
  }
})

document.addEventListener('visibilitychange', () => {
  schedule()
  if (document.visibilityState === 'visible') void refresh()
})
schedule()
void refresh()
