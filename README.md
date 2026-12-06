<p align="center">
  <img src="assets/icon.png" width="96" alt="">
</p>

<h1 align="center">Turntable for Spotify</h1>

<p align="center">
  Your Spotify music as a vinyl record spinning on a turntable in <a href="https://www.onorca.dev">Orca</a>'s sidebar.<br>
  Album art on the record's label, the song on top, controls underneath, and agents that play what you ask for.
</p>

<p align="center">
  <img src="assets/cover.jpg" alt="The Turntable panel with a record spinning on a turntable, the album art on its label, next to the headline Your music, spinning in Orca.">
</p>

## Features

<img src="docs/demo.gif" width="300" align="right" alt="The panel playing a song while the record turns and the tonearm plays it.">

- **A record for every song.** The song plays as a vinyl record on a walnut turntable, with the album art as its center label, an aluminium platter with strobe dots and an S-shaped tonearm. The record spins while the music plays. The tonearm drops onto the record, moves toward the label as the song goes on, and lifts back to its rest when you pause.
- **A wave that feels the beat.** A glowing wave around the record moves with the bass, mids and treble of what Spotify plays on your Mac, in the colors of the album cover. Every kick drum sends a ring rolling out.
- **The song on top.** The song name, the artist and the device it plays on sit above the turntable.
- **Karaoke lyrics.** Lyrics under the turntable follow the singer: each word of the current line fills in as it is sung, in a color taken from the album art. **Hide lyrics** tucks them away, and the panel remembers your choice.
- **Playback controls.** Previous, play/pause and next, right in the sidebar.
- **Recent artists.** At the bottom, your last 8 artists sit in a crate of small vinyl records, 4 across and 2 rows, with each artist's photo on the label. Click one to play that artist. The one playing now gets a ring in the cover's color.
- **Play it anywhere.** Click the device line above the turntable to pick where the music plays: this Mac, your phone, a speaker, a TV or any other Spotify Connect device. Under **Sound from this Mac**, play through your Mac's Bluetooth headphones and speakers (paired ones connect when you pick them), AirPlay speakers and TVs, a display or USB audio. Choosing this Mac opens Spotify there for you, and **Play on this Mac** does it in one click.
- **Ask an agent.** Claude Code and the other agents Orca launches get Spotify tools: "play Midnight City by M83", "queue something by Daft Punk", "what's playing?".
- **Status bar.** The current song shows in Orca's status bar. Click it to play or pause.
- **Full screen window.** The button in the panel's corner, or the **F** key, opens the turntable in its own full screen window: the turntable large on the left, the song, controls, lyrics and recent artists beside it, over the album cover blurred. It stays in step with the panel. **Esc** or the corner icon closes it, back to Orca.
- **Follows your theme.** Light and dark, with Orca's own colors.

<br clear="right">

<table>
  <tr>
    <td><img src="assets/screenshot-panel.jpg" alt="Three panels showing different songs, in dark and light themes."></td>
    <td><img src="assets/screenshot-lyrics.jpg" alt="The panel with karaoke lyrics: the line being sung fills in word by word."></td>
  </tr>
  <tr>
    <td><img src="assets/screenshot-wave.jpg" alt="A glowing wave around the record in the colors of the album cover."></td>
    <td><img src="assets/screenshot-agent.jpg" alt="An agent prompt playing a song through the spotify_play tool, and the panel showing it."></td>
  </tr>
  <tr>
    <td><img src="assets/screenshot-mac.jpg" alt="A panel with its device menu open, listing this Mac, an iPhone, a speaker and a TV, and the same song playing on this Mac."></td>
    <td><img src="assets/screenshot-artists.jpg" alt="A shelf of eight small vinyl records with artists' photos on their labels, under the turntable."></td>
  </tr>
  <tr>
    <td><img src="assets/screenshot-setup.jpg" alt="The setup card asking for a Spotify Client ID."></td>
    <td></td>
  </tr>
</table>

## Requirements

- **Orca** 1.4.276 or newer.
- **A Spotify account.** Showing the song works on any account. Spotify allows play, pause, skip and choosing songs from other apps only for **Premium** accounts.
- **macOS** for "Play on this Mac". Everything else works wherever Orca runs.
- **The Spotify app for Mac** is recommended, so the sound can come out of your Mac. Without it the plugin falls back to Spotify's web player in your browser.
- **For the music wave:** macOS 13 or newer, the Spotify app for Mac, and Apple's Command Line Tools (`xcode-select --install`), which build the small audio helper the first time.

## Install

Install from Orca's plugin directory, or from a terminal:

```sh
orca plugin install rsedano/spotify-cd
```

Orca shows what the plugin may do and asks you to approve it:

| Access | Why |
| --- | --- |
| Runs its own Node.js worker | Talks to Spotify, serves the agent tools and runs the login callback. |
| Its own settings | Your Spotify Client ID and the login port. |
| Its own encrypted secrets | Your Spotify login tokens. |
| Its own storage | Per-song lyrics timing you set with the − and + buttons. |

The music wave also needs macOS's **Screen & System Audio Recording** permission for Orca, which macOS asks for the first time the wave starts.

## Set up

You connect the plugin to a Spotify app of your own. It takes about two minutes and needs no client secret.

1. Open the [Spotify developer dashboard](https://developer.spotify.com/dashboard) and click **Create app**.
2. Give it any name and description.
3. Add this **Redirect URI** and click **Add**:
   ```text
   http://127.0.0.1:8888/callback
   ```
4. Under the APIs you will use, tick **Web API**. Accept the terms and click **Save**.
5. Open the app's **Settings** and copy its **Client ID**.
6. In Orca, open the **Turntable** panel in the right sidebar, paste the Client ID and click **Connect Spotify**.
7. Log in in the browser window that opens, and click **Agree**. The panel shows what you are playing.

A new Spotify app runs in development mode, where only users you add to its allowlist can log in. As its owner, you are always allowed.

## Use

### In the sidebar

Play something in Spotify on any device. The panel shows the song and spins the record.

- **Full screen window** (the corner button or **F**) opens the turntable in a window of its own, in full screen. With Google Chrome, Edge, Brave, Chromium or Vivaldi installed it is an app window without browser bars; otherwise it opens in your default browser, where **F** makes it full screen. **Esc** or the corner icon closes the window, back to Orca.
- **Previous, play/pause, next** control the device that is playing.
- **Volume** sits under them: drag the slider, or press the speaker at either end to go down or up 10%. It sets the volume of the device that is playing. Some speakers and TVs do not let Spotify change their volume; the slider is hidden for those.
- **Play on this Mac** appears when the music plays on another device, such as your phone. It moves the sound to your Mac and starts the Spotify app there if it is closed.
- **The device line** above the turntable opens the device menu. **Spotify devices** lists everything Spotify Connect can play on. **Sound from this Mac** lists the Mac's own outputs: the built-in speakers, connected and paired Bluetooth devices, AirPlay speakers and TVs on your network, displays and USB audio. Picking one plays Spotify on this Mac through it. A paired Bluetooth device is connected first. For AirPlay, macOS lets only its own controls switch, so the plugin opens Sound settings and you pick the speaker there once. **Pair a Bluetooth device…** opens Bluetooth settings for a new device.
- **Play** with nothing playing anywhere starts on your Mac.
- **Recent artists** sit under the lyrics: the last 8 artists you played, newest first, each on a small record. Click one to play that artist on the device that is playing, or on this Mac when nothing is. The artist of the song playing now comes first right away; the rest follow Spotify's history, which the panel checks again every 30 seconds and after each song.
- **Lyrics** sit at the bottom. With time-synced lyrics, the line being sung stays in the middle and fills in word by word. Most lyrics are timed per line, so the plugin spreads each line over its words by length and finishes before long instrumental breaks; lyrics timed per word follow those times exactly. When only plain lyrics exist, they show as text you can scroll. **Hide lyrics** and **Show lyrics** switch them off and on.
- **The music wave** moves while the music plays on this Mac. The first time, the plugin builds its audio helper, which takes a few seconds, and macOS may ask to allow Orca under Screen & System Audio Recording. Turn the wave off with the **Music wave** setting.
- **Timing.** When the music plays on this Mac, the lyrics follow the Spotify app's own position, read every 1.5 seconds, so they stay with the singer. If a song's lyrics run early or late anyway, usually because they were timed to another recording, press **−** to show them earlier or **+** to show them later, a quarter second at a time. The panel remembers it for that song; click the value to reset it.

The first time lyrics follow the Spotify app, macOS asks whether Orca may control Spotify. Allow it for the most exact timing. If you don't, the lyrics follow Spotify's Web API, which is close but can drift by up to a second.

### From an agent prompt

The plugin adds a `spotify` MCP server to the agents Orca launches. Open a new agent tab and ask in plain words:

```text
play Midnight City by M83
play the album Discovery by Daft Punk
queue Get Lucky
next song
pause
what's playing?
move the music to my Mac
play this on the living room speaker
play it on my AirPods
volume up
set the volume to 40%
```

| Tool | What it does |
| --- | --- |
| `spotify_play` | Searches and plays the best match on your Mac. `type` can be `track`, `album`, `artist` or `playlist`. |
| `spotify_queue` | Adds a song to play after the current one. |
| `spotify_search` | Lists matches with their `spotify:` URIs, to pick one. |
| `spotify_control` | `play`, `pause`, `next`, `previous`, or `to_mac`. |
| `spotify_volume` | Turns the volume up or down (`change`, such as `10` or `-10`), sets a level (`percent`, 0 to 100), or says the volume now. |
| `spotify_devices` | Lists the Spotify devices and the Mac's sound outputs, and which one plays now. |
| `spotify_transfer` | Moves the music to a device or output by name, such as `iPhone`, `this Mac`, `AirPods` or an AirPlay TV. |
| `spotify_now_playing` | Says what plays and on which device. |

If an agent does not list the `spotify` tools, register the server with Claude Code once and open a new tab:

```sh
claude mcp add --scope user --transport http spotify http://127.0.0.1:39417/mcp
```

The server only answers while Orca runs with the plugin enabled.

## Settings

Change these in Orca's Settings, under the plugin.

| Setting | Default | What it is |
| --- | --- | --- |
| Spotify Client ID | empty | The Client ID of your Spotify app. The panel sets it for you. |
| Login callback port | `8888` | Where Orca listens while you log in. Keep it in step with your app's Redirect URI. |
| Show lyrics | on | Show lyrics under the turntable. The panel's Show/Hide button changes it too. |
| Music wave | on | Draw the wave that moves with the music around the record. |

## Privacy and security

- **No client secret.** The login uses OAuth with PKCE, made for apps that cannot keep a secret.
- **What you played.** For the recent artists, the plugin reads your last 50 played songs from Spotify and keeps only the artists' names and pictures, in memory. Nothing is stored or sent elsewhere.
- **The full screen window** is served by the plugin on this Mac only (127.0.0.1), and only to pages that carry a random key kept in the plugin's secrets, so other websites cannot reach it. The app window uses its own browser profile, apart from your usual one.
- **Tokens stay on your machine.** They live in the plugin's encrypted secrets in Orca. **Disconnect Spotify** deletes them.
- **Spotify, and LRCLIB for lyrics.** The plugin talks to Spotify's accounts, Web API and image servers. While lyrics are shown, it also asks [LRCLIB](https://lrclib.net), a free and open lyrics database, for the song's lyrics, sending only its title, artist, album and length. Hide the lyrics and no request goes to LRCLIB.
- **Listening, not recording.** For the music wave, a small helper listens to the Spotify app's sound only, through macOS ScreenCaptureKit. Each moment of sound becomes 32 loudness numbers, which the panel draws, and is then dropped. Nothing is saved or sent anywhere, and the helper runs only while the panel is open and music plays on this Mac. It is built on your Mac from source that ships with the plugin, in `src/audio-helper.ts`.
- **Sound outputs.** To list and switch the Mac's sound outputs, a second small helper, built on your Mac from `src/output-helper.ts`, asks macOS for its audio outputs and paired Bluetooth devices, and looks for AirPlay receivers on your local network. It only changes the sound output when you pick one, and sends nothing anywhere.
- **Reading the Spotify app.** On a Mac, while synced lyrics are shown and music plays there, the plugin asks the Spotify app for its position and current song with AppleScript. It never starts Spotify for this and reads nothing else.
- **Local servers only.** The login callback (port 8888, only while you log in) and the agent tools (port 39417) listen on `127.0.0.1`. The tool server refuses requests from web pages.
- **Narrow Spotify access.** It asks for reading and controlling playback and reading what you played lately, nothing about your library or profile.

## Troubleshooting

| You see | Do this |
| --- | --- |
| "Spotify only allows play, pause, next and previous… for Premium accounts" | Spotify refuses playback control for free accounts. Showing the song still works. |
| "No active device" | Open Spotify on any device, or press **Play on this Mac**. |
| "The Spotify app on this Mac is still starting" | Spotify took a while to launch. Try again in a moment. |
| "Port 8888 is busy" | Change **Login callback port** in the settings, and the Redirect URI in your Spotify app to match. |
| `INVALID_CLIENT: Invalid redirect URI` in the browser | The Redirect URI in your Spotify app must match the one the panel shows, character for character. |
| The wave does not move | It follows the Spotify app on this Mac only. If the panel asks for permission, allow Orca under Screen & System Audio Recording in System Settings, Privacy & Security, then reopen the panel. If it asks for the Command Line Tools, run `xcode-select --install`. |
| Lyrics run ahead of or behind the singer | Press **−** or **+** next to **Hide lyrics** until they match. If macOS asked whether Orca may control Spotify and you said no, allow it in System Settings, under Privacy & Security, then Automation. |
| "No lyrics found for this song" | LRCLIB has no lyrics for it yet. Anyone can add lyrics at [lrclib.net](https://lrclib.net). |
| The agent has no `spotify` tools | Open a new agent tab after approving the plugin, or run the `claude mcp add` command above. |
| A Bluetooth device is missing | Only paired devices are listed. Pick **Pair a Bluetooth device…** in the device menu, pair it in Bluetooth settings, then open the menu again. If macOS asks whether Orca may use Bluetooth, allow it. |
| AirPlay speakers are missing | They must be on and on the same network as the Mac. If macOS asks whether Orca may find devices on your local network, allow it. |
| "Reconnect Spotify once to show the artists you played last" | Version 2.0 asks Spotify for one more permission, reading what you played lately. Press **Reconnect Spotify** under Recent artists and log in again. |
| Anything else | `orca plugin logs rsedano.spotify-cd` shows what the plugin logged. |

To remove the plugin, run `orca plugin uninstall rsedano.spotify-cd`. If you added the server to Claude Code, also run `claude mcp remove spotify`.

## Develop

```sh
git clone https://github.com/rsedano/spotify-cd && cd spotify-cd
npm install              # TypeScript and Node typings, for type checking only
npm run typecheck
npm test                 # orca plugin test .
orca plugin dev watch .  # loads the folder into Orca and reloads on save
```

Orca runs the TypeScript as written. There is no build step.

| File | Role |
| --- | --- |
| `src/panel.ts` | The sidebar panel: the turntable, the song and the controls. It asks the worker for the state every 3 seconds while visible. |
| `src/worker.ts` | The Node worker: Spotify login, token refresh, Web API calls, album art, the status bar and the agent tools. |
| `src/mcp.ts` | A small MCP server over HTTP for the agent tools. |
| `src/lyrics.ts` | Looks lyrics up on LRCLIB, parses time-synced LRC (word timings too) and times each word for the karaoke fill. |
| `src/wave.ts` | The music wave: smoothing, kick detection, cover colors and drawing. |
| `src/audio.ts` | Builds and runs the audio helper while a panel wants the wave. |
| `src/audio-helper.ts` | The helper's Swift source: listens to the Spotify app and measures 32 frequency bands. |
| `src/outputs.ts`, `src/output-helper.ts` | Lists and switches the Mac's sound outputs (Bluetooth, AirPlay, displays, USB) through a second Swift helper. |
| `src/spotify.ts` | Pure helpers: PKCE, the login URL, reading Spotify's player data, finding this Mac. |
| `src/window.ts`, `src/web-bundle.ts` | The full screen window: a local server that serves the panel's code (built into `src/web-bundle.ts` by `node scripts/build-web.mjs`) with a stand-in for Orca's panel API. |
| `src/protocol.ts` | The typed contract between the panel and the worker. |
| `scripts/media/make.sh` | Renders the icon, cover, screenshots and demo GIF from the real panel code. |

Panels in Orca cannot reach the network, so the worker downloads the album art and hands it to the panel as a `data:` URL.

The album covers and lyrics in the images are made up: Neon Harbor, Paper Moons and Low Tide are not real records.

Lyrics are provided by [LRCLIB](https://lrclib.net), a community-built lyrics database.

## License

[MIT](LICENSE)

Not affiliated with or endorsed by Spotify. Spotify is a trademark of Spotify AB.
