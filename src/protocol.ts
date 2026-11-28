// The panel <-> worker contract, declared once: src/panel.ts and src/worker.ts both read it.
export {}

declare global {
  /** The song or episode Spotify is playing. `artUrl` is fetched through `art.get`. */
  type SpotifyTrack = {
    id: string
    name: string
    artists: string
    album: string
    artUrl: string | null
  }

  /** The Spotify Connect device playing now. */
  type PlayerDevice = { name: string; type: string; isThisMac: boolean }

  /** Everything the panel draws. */
  type PlayerState = {
    /** `needs-client-id`: no Spotify app yet. `disconnected`: app set, not logged in. */
    connection: 'needs-client-id' | 'disconnected' | 'connected'
    /** The Redirect URI the Spotify app must list. */
    redirectUri: string
    playing: boolean
    track: SpotifyTrack | null
    device: PlayerDevice | null
    /** A problem to show the person, such as no active device or Premium being required. */
    message: string | null
  }

  type PlayerAction = 'play' | 'pause' | 'next' | 'previous'
}

declare module 'orca' {
  interface PluginRequests {
    /** What Spotify plays now. */
    'player.state': { output: PlayerState }
    /** Runs one control on the active device and answers the new state. */
    'player.control': { input: { action: PlayerAction }; output: PlayerState }
    /** Moves playback to this Mac, starting the Spotify app first when it is installed. */
    'player.toMac': { output: PlayerState }
    /** An album image as a data: URL, since panels cannot load from the network. */
    'art.get': { input: { url: string }; output: { dataUrl: string } }
    /** Starts the login: saves `clientId` when given, listens for the callback, answers the URL to open. */
    'auth.start': { input: { clientId?: string }; output: { url: string } }
    /** Forgets the Spotify tokens. */
    'auth.disconnect': { output: PlayerState }
  }
  interface PluginPanelEvents {
    /** Posted when the login finishes or fails. */
    'player.changed': PlayerState
  }
}
