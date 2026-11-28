# Spotify CD

An Orca sidebar panel that shows what you are playing on Spotify as a spinning CD:

- The CD spins while a song plays and stops when you pause.
- The album art is printed on the disc.
- The song name sits on top of the CD, with the artist under it.
- Previous, play/pause and next buttons control your active Spotify device.
- A line under the song says where it plays. When that is another device, such as your iPhone,
  **Play on this Mac** moves the sound to this Mac. Play also starts on this Mac when nothing
  is playing anywhere.

## Play songs from an agent prompt

The plugin gives the agents Orca launches, such as Claude Code, a `spotify` MCP server. Ask in
plain words, for example "play Midnight City by M83", "queue something by Daft Punk" or "what's
playing?". The tools:

| Tool | What it does |
| --- | --- |
| `spotify_play` | Searches and plays the best match on this Mac. `type` can be album, artist or playlist. |
| `spotify_queue` | Adds a song after the current one. |
| `spotify_search` | Lists matches with their `spotify:` uris. |
| `spotify_control` | Play, pause, next, previous, or `to_mac`. |
| `spotify_now_playing` | Says what plays and where. |

Agents started before you approved the plugin do not see the tools; open a new agent tab. The
server listens on `http://127.0.0.1:39417/mcp`, only while the plugin runs, and refuses requests
from web pages. To use it from a Claude Code session Orca did not launch:

```sh
claude mcp add --transport http spotify http://127.0.0.1:39417/mcp
```

Orca keeps the worker running through a status bar item that shows the song; clicking it plays
or pauses.

For the sound to come out of the Mac, Spotify must run on it. Install the Spotify app for Mac
(<https://www.spotify.com/download/mac/> or `brew install --cask spotify`); the plugin starts it
for you when needed. Without the app, the plugin opens Spotify's web player in your browser
instead, which works once you are logged in there.

Play, pause, next and previous need **Spotify Premium**; Spotify refuses them for free accounts.
Showing the song works on any account.

## Set up

1. Create an app at <https://developer.spotify.com/dashboard>.
   - Pick **Web API**.
   - Add the Redirect URI `http://127.0.0.1:8888/callback`.
2. Load the plugin into Orca from this folder and approve it:

   ```sh
   orca plugin dev load .
   ```

   Orca prints what the plugin may do and the `--approve <fingerprint>` command to run.
3. Open the **Spotify CD** panel in Orca's right sidebar.
4. Paste the app's **Client ID** and press **Connect Spotify**, then log in in your browser.

The login uses PKCE, so no client secret is stored anywhere. Tokens are kept in the plugin's
encrypted secrets; **Disconnect Spotify** deletes them. If port 8888 is busy, change
**Login callback port** in the plugin's settings and update the Redirect URI to match.

## How it works

| File | Role |
| --- | --- |
| `src/panel.ts` | The HTML panel: the CD, the title and the controls. It polls the worker every 3 s while visible. |
| `src/worker.ts` | The Node worker: login callback server, token refresh, Web API calls and album art. |
| `src/mcp.ts` | The MCP server agents call. |
| `src/spotify.ts` | Pure helpers: PKCE, the login URL, mapping Spotify's player JSON. |
| `src/protocol.ts` | The typed panel ↔ worker contract. |

Panels cannot reach the network, so the worker downloads the album art and hands it to the panel
as a `data:` URL. It only fetches from Spotify's image hosts.

## Develop

```sh
npm install           # TypeScript and Node typings, for type checking only
npm run typecheck
npm test              # orca plugin test .
orca plugin dev watch .
```
