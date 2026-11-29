// This Mac's sound outputs, through the native helper in src/output-helper.ts: what macOS offers
// now (built-in speakers, Bluetooth, HDMI, USB), paired Bluetooth devices that are not connected,
// and AirPlay speakers and TVs on the network.
import { execFile } from 'node:child_process'
import { buildHelper } from './audio'
import { OUTPUT_SOURCE } from './output-helper'

/** Runs one helper command and answers its JSON, or throws the helper's own error sentence. */
export async function runOutputHelper(args: string[]): Promise<unknown> {
  const binary = await buildHelper(OUTPUT_SOURCE, 'mac-outputs', "switch this Mac's sound output")
  return new Promise((resolve, reject) =>
    execFile(binary, args, { timeout: 20_000 }, (error, stdout) => {
      const line = String(stdout).trim().split('\n').pop() ?? ''
      let answer: unknown
      try {
        answer = JSON.parse(line)
      } catch {
        return reject(error ?? new Error('The sound output helper gave no answer.'))
      }
      const problem = (answer as { error?: unknown })?.error
      if (typeof problem === 'string') return reject(Object.assign(new Error(problem), { code: 'output_failed' }))
      resolve(answer)
    })
  )
}

const ORDER: Record<MacOutput['kind'], number> = { builtin: 0, display: 1, wired: 2, bluetooth: 3, airplay: 4 }

/** Puts the outputs in menu order: connected ones first, built-in speakers on top. */
export function sortOutputs(outputs: MacOutput[]): MacOutput[] {
  return [...outputs].sort(
    (a, b) =>
      Number(b.connected) - Number(a.connected) ||
      ORDER[a.kind] - ORDER[b.kind] ||
      a.name.localeCompare(b.name)
  )
}
