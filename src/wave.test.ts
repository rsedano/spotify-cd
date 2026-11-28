import { assert, test } from 'orca/testing'
import { BANDS, createWave, feedWave, paletteFrom, stepWave, waveRadii } from './wave'

const levels = (bass: number, rest = 20) => Array.from({ length: BANDS }, (_, i) => (i < 5 ? bass : rest))

test('a bass jump above its average is a kick, at most every 220 ms', () => {
  const wave = createWave()
  for (let t = 0; t < 2000; t += 66) feedWave(wave, levels(30), t)
  feedWave(wave, levels(90), 2000)
  assert.equal(wave.ripples.length, 1)
  feedWave(wave, levels(95), 2100)
  assert.equal(wave.ripples.length, 1)
  for (let t = 2200; t < 4000; t += 66) feedWave(wave, levels(30), t)
  feedWave(wave, levels(90), 4000)
  assert.equal(wave.ripples.length, 2)
})

test('rises fast, falls slowly, and settles when paused or silent', () => {
  const wave = createWave()
  feedWave(wave, levels(100, 100), 0)
  stepWave(wave, 16, true)
  assert.ok(wave.shown[0] > 0.4)
  for (let i = 0; i < 30; i++) stepWave(wave, 16, true)
  assert.ok(wave.shown[0] > 0.95)
  stepWave(wave, 32, false)
  assert.ok(wave.shown[0] > 0.8, 'falls back gently')
  for (let i = 0; i < 80; i++) stepWave(wave, 5000, true)
  assert.ok(wave.shown[0] < 0.01, 'no levels for a while: back to rest')
})

test('puts bass at the bottom and treble at the top, mirrored left and right', () => {
  const shown = Array.from({ length: BANDS }, (_, i) => (i === 0 ? 1 : 0))
  const radii = waveRadii(shown, 100, 40, 128)
  assert.ok(radii[64] > radii[0], 'bottom (bass) reaches further than top')
  assert.equal(Math.round(radii[32]), Math.round(radii[96]))
})

test('takes the cover colors, most present first, and silver for grey covers', () => {
  const pixels = new Uint8ClampedArray(4 * 100)
  for (let i = 0; i < 100; i++) {
    const [r, g, b] = i < 70 ? [230, 40, 120] : [30, 120, 220]
    pixels.set([r, g, b, 255], i * 4)
  }
  const colors = paletteFrom(pixels)
  assert.equal(colors.length, 3)
  assert.match(colors[0], /^rgb\(255, 4\d, 13\d\)$/)
  assert.match(colors[1], /^rgb\(3\d, 1[34]\d, 255\)$/)
  assert.deepEqual(paletteFrom(new Uint8ClampedArray(4 * 10).fill(128)), ['#e9ecef', '#9aa0a6', '#cfd3d8'])
})
