// The music wave around the CD: levels from the Spotify app's sound (32 bands, bass first),
// eased for smooth motion, with a ripple on each kick drum, drawn in the album cover's colors.
// No DOM here beyond a canvas context, so it draws the same in the panel and in the image kit.

export const BANDS = 32

export type Ripple = { at: number; strength: number }
export type WaveState = {
  /** Latest levels from the helper, 0 to 1. */
  target: number[]
  /** What is drawn: eases toward `target` every frame. */
  shown: number[]
  /** Slow average of the bass, to spot kicks rising above it. */
  bassAverage: number
  lastKick: number
  ripples: Ripple[]
  /** When levels last arrived; without them the wave settles back. */
  updatedAt: number
}

export const createWave = (): WaveState => ({
  target: new Array(BANDS).fill(0),
  shown: new Array(BANDS).fill(0),
  bassAverage: 0,
  lastKick: 0,
  ripples: [],
  updatedAt: 0
})

const mean = (values: number[], from: number, to: number) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += values[i] ?? 0
  return sum / (to - from)
}

/** New levels from the helper (0 to 100); a bass jump well above its average is a kick. */
export function feedWave(state: WaveState, levels: number[], now: number): void {
  state.target = Array.from({ length: BANDS }, (_, i) => Math.min(1, Math.max(0, (levels[i] ?? 0) / 100)))
  state.updatedAt = now
  const bass = mean(state.target, 0, 5)
  if (bass > 0.5 && bass > state.bassAverage + 0.12 && now - state.lastKick > 220) {
    state.lastKick = now
    state.ripples.push({ at: now, strength: Math.min(1, (bass - state.bassAverage) * 4) })
    if (state.ripples.length > 6) state.ripples.shift()
  }
  state.bassAverage = state.bassAverage * 0.9 + bass * 0.1
}

/** Eases the drawn levels toward the latest ones: hits rise fast and fall slowly. */
export function stepWave(state: WaveState, now: number, playing: boolean): void {
  const stale = !playing || now - state.updatedAt > 900
  for (let i = 0; i < BANDS; i++) {
    const target = stale ? 0 : state.target[i]
    const shown = state.shown[i]
    state.shown[i] = shown + (target - shown) * (target > shown ? 0.45 : 0.1)
  }
  state.ripples = state.ripples.filter((ripple) => now - ripple.at < 900)
}

/**
 * Up to three colors from the album cover, most present first: pixels grouped by hue, weighted
 * by how vivid they are. Grey covers give silver tones, like the disc.
 */
export function paletteFrom(pixels: Uint8ClampedArray): string[] {
  const buckets = Array.from({ length: 12 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }))
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i] / 255
    const g = pixels[i + 1] / 255
    const b = pixels[i + 2] / 255
    const max = Math.max(r, g, b)
    const chroma = max - Math.min(r, g, b)
    if (max < 0.2 || chroma < 0.12) continue
    const hue = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
    const bucket = buckets[Math.floor(hue * 2) % 12]
    const weight = (chroma / max) * max
    bucket.weight += weight
    bucket.r += r * weight
    bucket.g += g * weight
    bucket.b += b * weight
  }
  const total = buckets.reduce((sum, bucket) => sum + bucket.weight, 0)
  const colors = buckets
    .filter((bucket) => bucket.weight > total * 0.06)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)
    .map((bucket) => {
      // Brighten toward full value so the glow reads on dark backgrounds.
      const [r, g, b] = [bucket.r, bucket.g, bucket.b].map((c) => c / bucket.weight)
      const lift = 1 / Math.max(r, g, b, 0.01)
      const scale = (c: number) => Math.round(Math.min(1, c * Math.min(lift, 1.6)) * 255)
      return `rgb(${scale(r)}, ${scale(g)}, ${scale(b)})`
    })
  if (colors.length === 0) return ['#e9ecef', '#9aa0a6', '#cfd3d8']
  while (colors.length < 3) colors.push(colors[colors.length % Math.max(1, colors.length)])
  return colors
}

/** The wave's radius at each of `points` angles, starting at the top, going clockwise. */
export function waveRadii(shown: number[], base: number, amplitude: number, points = 128): number[] {
  const bass = mean(shown, 0, 5)
  return Array.from({ length: points }, (_, k) => {
    // Mirror the bands left and right: bass at the bottom, treble at the top.
    const f = k / points
    const fromTop = f <= 0.5 ? f * 2 : (1 - f) * 2
    const position = (1 - fromTop) * (BANDS - 1)
    const low = Math.floor(position)
    const high = Math.min(BANDS - 1, low + 1)
    const level = shown[low] + (shown[high] - shown[low]) * (position - low)
    return base + bass * amplitude * 0.35 + level * amplitude * 0.75
  })
}

function closedCurve(context: CanvasRenderingContext2D, center: number, radii: number[]): void {
  const points = radii.map((radius, k) => {
    const angle = (k / radii.length) * Math.PI * 2 - Math.PI / 2
    return [center + Math.cos(angle) * radius, center + Math.sin(angle) * radius]
  })
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  context.beginPath()
  const start = mid(points[points.length - 1], points[0])
  context.moveTo(start[0], start[1])
  points.forEach((point, k) => {
    const next = mid(point, points[(k + 1) % points.length])
    context.quadraticCurveTo(point[0], point[1], next[0], next[1])
  })
  context.closePath()
}

/** Draws the wave on a square canvas `size` CSS pixels wide, around a disc of `discRadius`. */
export function drawWave(
  context: CanvasRenderingContext2D,
  size: number,
  discRadius: number,
  state: WaveState,
  colors: string[],
  now: number
): void {
  context.clearRect(0, 0, size, size)
  const center = size / 2
  const base = discRadius + 1
  const amplitude = size / 2 - base - 6
  const bass = mean(state.shown, 0, 5)
  const gradient = () => {
    const conic = context.createConicGradient(-Math.PI / 2, center, center)
    conic.addColorStop(0, colors[0])
    conic.addColorStop(0.33, colors[1])
    conic.addColorStop(0.66, colors[2])
    conic.addColorStop(1, colors[0])
    return conic
  }

  // Soft outer glow: the whole spectrum, swelling with the bass. Only the ring outside the
  // disc is filled, so the CD's center hole still shows the panel behind it.
  context.save()
  closedCurve(context, center, waveRadii(state.shown, base, amplitude))
  context.moveTo(center + base - 1, center)
  context.arc(center, center, base - 1, 0, Math.PI * 2, true)
  context.fillStyle = gradient()
  context.globalAlpha = 0.34 + bass * 0.4
  context.shadowColor = colors[0]
  context.shadowBlur = 12 + bass * 30
  context.fill('evenodd')
  context.restore()

  // A crisper inner line on top.
  context.save()
  closedCurve(context, center, waveRadii(state.shown, base, amplitude * 0.55))
  context.strokeStyle = gradient()
  context.lineWidth = 2.5
  context.globalAlpha = 0.6 + bass * 0.4
  context.stroke()
  context.restore()

  // A ring that rolls outward on each kick drum.
  for (const ripple of state.ripples) {
    const age = (now - ripple.at) / 900
    context.save()
    context.beginPath()
    context.arc(center, center, base + age * amplitude * 1.1, 0, Math.PI * 2)
    context.strokeStyle = colors[1]
    context.lineWidth = 2.5 * (1 - age) + 0.5
    context.globalAlpha = (1 - age) * 0.7 * ripple.strength
    context.stroke()
    context.restore()
  }
}
