import { request as httpRequest } from 'node:http'
import { assert, test } from 'orca/testing'
import { WEB_FILES, WEB_SOURCE_HASH } from './web-bundle'
import { startWindowServer, type WindowHandler } from './window'

// @ts-expect-error: a plain JavaScript module, used only by this test and the build.
import { sourceHash } from '../scripts/build-web.mjs'

test('the window bundle is built from the current panel code (run node scripts/build-web.mjs)', () => {
  assert.equal(WEB_SOURCE_HASH, sourceHash())
  assert.match(WEB_FILES['panel.js'], /from '\.\/wave\.js'/)
})

function call(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers }, (response) => {
      let body = ''
      response.on('data', (chunk) => (body += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }))
    })
    request.on('error', reject)
    request.end(options.body)
  })
}

test('the window server serves the page with its key and runs requests only with it', async () => {
  const handlers = new Map<string, WindowHandler>([
    ['player.state', (async () => ({ playing: true })) as WindowHandler],
    ['boom', (async () => {
      throw Object.assign(new Error('Nope.'), { code: 'bad' })
    }) as WindowHandler]
  ])
  const server = await startWindowServer({ port: 0, key: 'k3y', handlers, log: () => {} })
  const origin = new URL(server.url).origin
  try {
    assert.equal((await call(server.url)).status, 200)
    assert.match((await call(server.url)).body, /window\.turntableWindow = true/)
    assert.equal((await call(`${origin}/?key=wrong`)).status, 403)
    assert.equal((await call(`${origin}/panel.js`)).status, 200)

    const rpc = (headers: Record<string, string>, name = 'player.state') =>
      call(`${origin}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ name })
      })
    const ok = await rpc({ 'X-Turntable-Key': 'k3y' })
    assert.deepEqual(JSON.parse(ok.body), { result: { playing: true } })
    assert.equal((await rpc({})).status, 403)
    // Another website, even with the key: refused.
    assert.equal((await rpc({ 'X-Turntable-Key': 'k3y', Origin: 'https://example.com' })).status, 403)
    assert.equal((await rpc({ 'X-Turntable-Key': 'k3y' }, 'auth.unknown')).status, 404)
    const failed = await rpc({ 'X-Turntable-Key': 'k3y' }, 'boom')
    assert.equal(failed.status, 500)
    assert.deepEqual(JSON.parse(failed.body), { error: 'Nope.', code: 'bad' })
    // A name other than this address (DNS rebinding) is refused.
    assert.equal((await call(server.url, { headers: { Host: 'evil.example' } })).status, 421)
  } finally {
    server.close()
  }
})
