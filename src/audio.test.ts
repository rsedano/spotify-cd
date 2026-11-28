import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { assert, test } from 'orca/testing'
import { AudioMeter } from './audio'

class FakeHelper extends EventEmitter {
  stdout = new PassThrough()
  stdin = new PassThrough()
  killed = false
  kill(): boolean {
    this.killed = true
    this.emit('exit', 0)
    return true
  }
}
const fakeHelper = () => new FakeHelper()

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

test('starts the helper on ask, passes levels at most 15 times a second, stops when idle', async () => {
  let now = 0
  const helper = fakeHelper()
  const posts: { event: string; payload: unknown }[] = []
  const meter = new AudioMeter({
    start: async () => helper as unknown as ChildProcess,
    post: (event, payload) => posts.push({ event, payload }),
    log: () => {},
    now: () => now
  })
  assert.deepEqual(meter.ask(), { state: 'starting' })
  await settle()
  helper.stdout.write('{"status":"running"}\n{"b":[10,20]}\n')
  await settle()
  assert.equal(meter.status.state, 'running')
  now = 30
  helper.stdout.write('{"b":[11,21]}\n')
  now = 80
  helper.stdout.write('{"b":[12,22]}\n')
  await settle()
  const levels = posts.filter((post) => post.event === 'audio.levels').map((post) => post.payload)
  assert.deepEqual(levels, [{ b: [10, 20] }, { b: [12, 22] }])

  now = 9000
  meter.tick()
  assert.equal(helper.killed, true)
  assert.equal(meter.status.state, 'off')
})

test('reports a missing permission and waits before trying again', async () => {
  let now = 0
  let starts = 0
  const meter = new AudioMeter({
    start: async () => {
      starts++
      const helper = fakeHelper()
      setTimeout(() => helper.stdout.write('{"error":"permission","message":"declined"}\n'), 1)
      return helper as unknown as ChildProcess
    },
    post: () => {},
    log: () => {},
    now: () => now
  })
  meter.ask()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(meter.status.state, 'unavailable')
  assert.equal(meter.status.reason, 'permission')
  assert.match(meter.status.message ?? '', /Screen & System Audio Recording/)
  meter.ask()
  assert.equal(starts, 1, 'no retry right away')
  now = 31_000
  meter.stop()
  meter.ask()
  await settle()
  assert.equal(starts, 2)
})

test('explains when the Command Line Tools are missing', async () => {
  const meter = new AudioMeter({
    start: async () => {
      throw Object.assign(new Error('Install Apple\'s Command Line Tools'), { code: 'needs_tools' })
    },
    post: () => {},
    log: () => {}
  })
  meter.ask()
  await settle()
  assert.deepEqual(
    { state: meter.status.state, reason: meter.status.reason },
    { state: 'unavailable', reason: 'needs_tools' }
  )
})
