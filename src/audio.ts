// Runs the native helper (src/audio-helper.ts) that measures the Spotify app's sound, and passes
// its levels to the panels. Only while a panel asks: it stops a few seconds after the last ask.
import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SWIFT_SOURCE } from './audio-helper'

export type AudioStatus = {
  state: 'off' | 'starting' | 'running' | 'unavailable'
  /** Why it is unavailable: permission, spotify_not_running, needs_tools, unsupported, failed. */
  reason?: string
  message?: string
}

const IDLE_STOP_MS = 8000
const POST_EVERY_MS = 66
const RETRY_MS: Record<string, number> = { permission: 30_000, needs_tools: 60_000, unsupported: Infinity }

/**
 * Compiles a Swift helper once per source version into ~/Library/Caches, and answers its path.
 * `purpose` finishes the sentences that explain a failure, such as "make the wave follow the music".
 */
export async function buildHelper(
  code = SWIFT_SOURCE,
  name = 'spotify-audio',
  purpose = 'make the wave follow the music'
): Promise<string> {
  if (process.platform !== 'darwin') {
    throw Object.assign(new Error(`macOS is needed to ${purpose}.`), { code: 'unsupported' })
  }
  const hash = createHash('sha256').update(code).digest('hex').slice(0, 12)
  const dir = join(homedir(), 'Library', 'Caches', 'cd-player-for-spotify')
  const binary = join(dir, `${name}-${hash}`)
  if (existsSync(binary)) return binary
  mkdirSync(dir, { recursive: true })
  const source = `${binary}.swift`
  writeFileSync(source, code)
  await new Promise<void>((resolve, reject) =>
    execFile(
      'xcrun',
      ['swiftc', '-O', '-swift-version', '5', '-o', binary, source],
      { timeout: 240_000 },
      (error, _stdout, stderr) => {
        if (!error) return resolve()
        const missing = /ENOENT|invalid active developer path|unable to find utility/i.test(
          `${error.message} ${stderr}`
        )
        reject(
          Object.assign(
            new Error(
              missing
                ? `Install Apple's Command Line Tools (run xcode-select --install) to ${purpose}.`
                : `Building the ${name} helper failed: ${String(stderr).split('\n')[0] || error.message}`
            ),
            { code: missing ? 'needs_tools' : 'failed' }
          )
        )
      }
    )
  )
  return binary
}

export async function startHelper(): Promise<ChildProcess> {
  const binary = await buildHelper()
  return spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'] })
}

export class AudioMeter {
  status: AudioStatus = { state: 'off' }
  private child: ChildProcess | null = null
  private lastAsk = 0
  private lastPost = Number.NEGATIVE_INFINITY
  private retryAt = 0

  constructor(
    private readonly deps: {
      start: () => Promise<ChildProcess>
      post: (event: 'audio.levels' | 'audio.status', payload: never) => void
      log: (message: string) => void
      now?: () => number
    }
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** A panel wants levels: starts the helper when it is not running. Answers the status. */
  ask(): AudioStatus {
    this.lastAsk = this.now()
    if (!this.child && this.status.state !== 'starting' && this.now() >= this.retryAt) void this.launch()
    return this.status
  }

  /** Stops the helper once no panel has asked for a while. */
  tick(): void {
    if (this.child && this.now() - this.lastAsk > IDLE_STOP_MS) this.stop()
  }

  stop(): void {
    const child = this.child
    this.child = null
    child?.stdin?.end()
    child?.kill()
    if (this.status.state !== 'unavailable') this.setStatus({ state: 'off' })
  }

  private setStatus(status: AudioStatus): void {
    this.status = status
    this.deps.post('audio.status', status as never)
  }

  private fail(reason: string, message: string): void {
    this.retryAt = this.now() + (RETRY_MS[reason] ?? 5000)
    this.setStatus({ state: 'unavailable', reason, message })
  }

  private async launch(): Promise<void> {
    this.setStatus({ state: 'starting' })
    let child: ChildProcess
    try {
      child = await this.deps.start()
    } catch (error) {
      const failure = error as Error & { code?: string }
      this.fail(failure.code ?? 'failed', failure.message)
      this.deps.log(`music wave unavailable: ${failure.message}`)
      return
    }
    this.child = child
    let pending = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) this.onLine(line)
    })
    child.on('exit', () => {
      if (this.child !== child) return
      this.child = null
      if (this.status.state === 'running' || this.status.state === 'starting') {
        this.retryAt = this.now() + 2000
        this.setStatus({ state: 'off' })
      }
    })
    child.on('error', (error) => this.fail('failed', error.message))
  }

  private onLine(line: string): void {
    let message: { b?: unknown; status?: unknown; error?: unknown; message?: unknown }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (Array.isArray(message.b)) {
      const now = this.now()
      if (now - this.lastPost < POST_EVERY_MS) return
      this.lastPost = now
      this.deps.post('audio.levels', { b: message.b.map((value) => Number(value) || 0) } as never)
    } else if (message.status === 'running') {
      this.setStatus({ state: 'running' })
    } else if (typeof message.error === 'string') {
      const text = typeof message.message === 'string' ? message.message : message.error
      const reason = message.error
      this.fail(
        reason,
        reason === 'permission'
          ? 'Allow Orca under Screen & System Audio Recording in System Settings, Privacy & Security, to make the wave follow the music.'
          : reason === 'spotify_not_running'
            ? 'The wave follows the Spotify app on this Mac.'
            : text
      )
    }
  }
}
