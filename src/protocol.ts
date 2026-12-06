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
    durationMs: number
    /** Podcast episodes have no lyrics. */
    episode: boolean
    /** The song's main artist; none for podcast episodes. */
    mainArtist: { id: string; name: string } | null
  }

  /** The Spotify Connect device playing now. */
  type PlayerDevice = {
    name: string
    type: string
    isThisMac: boolean
    /** On this Mac: the sound output it plays through, such as AirPods or the built-in speakers. */
    output?: { name: string; kind: MacOutput['kind'] } | null
    /** Its volume, 0 to 100; null when Spotify cannot change this device's volume. */
    volume: number | null
  }

  /** Everything the panel draws. */
  type PlayerState = {
    /** `needs-client-id`: no Spotify app yet. `disconnected`: app set, not logged in. */
    connection: 'needs-client-id' | 'disconnected' | 'connected'
    /** The Redirect URI the Spotify app must list. */
    redirectUri: string
    playing: boolean
    track: SpotifyTrack | null
    /** Where the song was when the worker read it; the panel moves it on while playing. */
    progressMs: number
    /** When Spotify measured `progressMs`, as Date.now(). */
    sampledAt: number
    device: PlayerDevice | null
    /** A problem to show the person, such as no active device or Premium being required. */
    message: string | null
  }

  type PlayerAction = 'play' | 'pause' | 'next' | 'previous'

  /** An artist played lately. `imageUrl` is their photo, or the cover of their latest song played. */
  type RecentArtist = { id: string; name: string; uri: string; imageUrl: string | null }

  /** A Spotify Connect device the music can move to. `this-mac` stands in for this Mac when
   *  Spotify is not open there yet; choosing it starts the Spotify app. */
  type DeviceChoice = { id: string; name: string; type: string; active: boolean; isThisMac: boolean }

  /** One of this Mac's sound outputs. Bluetooth devices that are paired but not connected, and
   *  AirPlay speakers and TVs, have `connected: false`. */
  type MacOutput = {
    id: string
    name: string
    kind: 'builtin' | 'display' | 'wired' | 'bluetooth' | 'airplay'
    active: boolean
    connected: boolean
  }

  type AudioWaveStatus = {
    state: 'off' | 'starting' | 'running' | 'unavailable'
    reason?: string
    message?: string
  }

  type SongLyrics =
    | {
        kind: 'synced'
        lines: { timeMs: number; text: string; words?: { timeMs: number; text: string }[] }[]
      }
    | { kind: 'plain'; text: string }
    | { kind: 'instrumental' }
    | { kind: 'none' }
}

declare module 'orca' {
  interface PluginRequests {
    /** What Spotify plays now. */
    'player.state': { output: PlayerState }
    /** Runs one control on the active device and answers the new state. */
    'player.control': { input: { action: PlayerAction }; output: PlayerState }
    /** Sets the active device's volume, 0 to 100, and answers the new state. */
    'player.volume': { input: { percent: number }; output: PlayerState }
    /** Moves playback to this Mac, starting the Spotify app first when it is installed. */
    'player.toMac': { output: PlayerState }
    /** The devices Spotify can play on, this Mac first. */
    'player.devices': { output: DeviceChoice[] }
    /** Moves playback to a device from `player.devices` and answers the new state. */
    'player.transfer': { input: { deviceId: string }; output: PlayerState }
    /** Opens the turntable in its own full screen window. */
    'window.open': { output: { opened: 'app' | 'browser' } }
    /** The last 8 artists played, newest first. `needsReconnect`: the login predates the permission. */
    'artists.recent': { output: { artists: RecentArtist[]; needsReconnect?: boolean } }
    /** Plays an artist from `artists.recent` on the active device, or on this Mac. */
    'artists.play': { input: { uri: string }; output: PlayerState }
    /** This Mac's sound outputs: speakers, Bluetooth, AirPlay, HDMI and USB. */
    'output.list': { output: MacOutput[] }
    /** Plays Spotify on this Mac through one output. AirPlay opens Sound settings to finish. */
    'output.select': { input: { id: string; name: string }; output: PlayerState }
    /** Opens macOS Bluetooth settings, to pair a new device. */
    'output.bluetoothSettings': { output: { opened: boolean } }
    /** An album image as a data: URL, since panels cannot load from the network. */
    'art.get': { input: { url: string }; output: { dataUrl: string } }
    /** The exact position from the Spotify app on this Mac; null when it cannot be read. */
    'player.position': {
      output: { trackId: string; positionMs: number; playing: boolean; sampledAt: number } | null
    }
    /** Keeps the music wave's audio helper running for a few more seconds; answers its status. */
    'audio.start': { output: AudioWaveStatus }
    /** Lyrics for a song, from LRCLIB; cached per track. */
    'lyrics.get': {
      input: { id: string; name: string; artists: string; album: string; durationMs: number }
      output: SongLyrics
    }
    /** Starts the login: saves `clientId` when given, listens for the callback, answers the URL to open. */
    'auth.start': { input: { clientId?: string }; output: { url: string } }
    /** Forgets the Spotify tokens. */
    'auth.disconnect': { output: PlayerState }
  }
  interface PluginPanelEvents {
    /** Posted when the login finishes or fails. */
    'player.changed': PlayerState
    /** The Spotify app's sound in 32 bands, bass first, each 0 to 100, about 15 times a second. */
    'audio.levels': { b: number[] }
    'audio.status': AudioWaveStatus
  }
}
