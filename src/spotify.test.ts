import { createHash } from 'node:crypto'
import { assert, test } from 'orca/testing'
import {
  buildAuthorizeUrl,
  createPkce,
  describeError,
  findThisMac,
  isClientId,
  isSpotifyImageUrl,
  mapPlayback,
  pickImage
} from './spotify'

test('the PKCE challenge is the S256 of the verifier', () => {
  const { verifier, challenge, state } = createPkce()
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'))
  assert.ok(verifier.length >= 43 && verifier.length <= 128)
  assert.ok(state.length > 10)
})

test('the authorize URL asks for playback scopes with PKCE', () => {
  const url = new URL(
    buildAuthorizeUrl({
      clientId: 'abc',
      redirectUri: 'http://127.0.0.1:8888/callback',
      challenge: 'ch',
      state: 'st'
    })
  )
  assert.equal(url.origin + url.pathname, 'https://accounts.spotify.com/authorize')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:8888/callback')
  assert.ok(url.searchParams.get('scope')?.includes('user-modify-playback-state'))
})

test('maps a playing track, picking the image nearest 300 px', () => {
  const view = mapPlayback({
    is_playing: true,
    item: {
      id: 't1',
      name: 'Song',
      type: 'track',
      artists: [{ name: 'A', id: 'a1' }, { name: 'B', id: 'b1' }],
      album: {
        name: 'Album',
        images: [
          { url: 'https://i.scdn.co/image/640', width: 640 },
          { url: 'https://i.scdn.co/image/300', width: 300 },
          { url: 'https://i.scdn.co/image/64', width: 64 }
        ]
      }
    }
  })
  assert.deepEqual(view, {
    playing: true,
    track: {
      id: 't1',
      name: 'Song',
      artists: 'A, B',
      album: 'Album',
      artUrl: 'https://i.scdn.co/image/300',
      durationMs: 0,
      episode: false,
      mainArtist: { id: 'a1', name: 'A' }
    },
    progressMs: 0
  })
})

test('maps a podcast episode and an empty player', () => {
  const view = mapPlayback({
    is_playing: false,
    item: { id: 'e1', name: 'Ep', type: 'episode', show: { name: 'Show' }, images: [] }
  })
  assert.equal(view.track?.artists, 'Show')
  assert.equal(view.track?.artUrl, null)
  assert.deepEqual(mapPlayback(null), { playing: false, track: null, progressMs: 0 })
  assert.equal(view.track?.episode, true)
  assert.equal(pickImage(undefined), null)
})

test('only fetches images from Spotify hosts', () => {
  assert.ok(isSpotifyImageUrl('https://i.scdn.co/image/ab67'))
  assert.ok(isSpotifyImageUrl('https://mosaic.scdn.co/640/x'))
  assert.ok(!isSpotifyImageUrl('http://i.scdn.co/image/ab67'))
  assert.ok(!isSpotifyImageUrl('https://evil.example/i.scdn.co'))
  assert.ok(!isSpotifyImageUrl('https://scdn.co.evil.example/x'))
})

test('client ids and error sentences', () => {
  assert.ok(isClientId('0123456789abcdef0123456789ABCDEF'))
  assert.ok(!isClientId('nope'))
  assert.match(describeError(404, 'NO_ACTIVE_DEVICE'), /No active device/)
  assert.match(describeError(403, 'PREMIUM_REQUIRED'), /Premium/)
})

test('finds this Mac among Spotify devices', () => {
  const phone = { id: 'p', name: 'iPhone', type: 'Smartphone' }
  const mac = { id: 'm', name: 'Alex’s MacBook Pro', type: 'Computer' }
  const other = { id: 'o', name: 'Work iMac', type: 'Computer' }
  const web = { id: 'w', name: 'Web Player (Chrome)', type: 'Computer' }
  const names = ["Alex's MacBook Pro", 'alexs-macbook-pro.local']
  assert.equal(findThisMac([phone, other, mac, web], names)?.id, 'm')
  assert.equal(findThisMac([phone, { ...mac, name: 'Something else' }], names)?.id, 'm')
  assert.equal(findThisMac([phone, web], names)?.id, 'w')
  assert.equal(findThisMac([phone], names), null)
  assert.equal(findThisMac([phone, { ...mac, is_restricted: true }], names), null)
})
