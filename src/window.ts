// The turntable in its own window: a small web server on this Mac that serves the panel's code
// (src/web-bundle.ts) with a stand-in for `window.orca`, so the same turntable, lyrics and recent
// artists run in a full screen browser window. Requests and events go through the worker, like
// the panel's. Only pages that carry this run's key may use it, and only from this server's own
// address, so other websites open in the browser cannot reach the worker.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { WEB_FILES } from './web-bundle'

export type WindowHandler = (input: never) => unknown

export type WindowServer = {
  url: string
  broadcast(event: string, payload: unknown): void
  close(): void
}

const MAX_BODY = 64 * 1024

/** The page: Orca's dark colors, the stand-in for `window.orca`, then the panel itself. */
export function windowPage(key: string): string {
  return `<!doctype html>
<html class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Turntable</title>
<style>
:root {
  --orca-background: #050506; --orca-foreground: #f4f4f5; --orca-muted-foreground: rgba(255,255,255,.62);
  --orca-border: rgba(255,255,255,.16); --orca-secondary: rgba(255,255,255,.1); --orca-secondary-foreground: #fff;
  --orca-primary: #fff; --orca-primary-foreground: #111; --orca-card: rgba(20,20,24,.92); --orca-card-foreground: #f4f4f5;
  --orca-popover: rgba(24,24,28,.96); --orca-popover-foreground: #f4f4f5; --orca-accent: rgba(255,255,255,.1);
  --orca-muted: rgba(255,255,255,.08); --orca-input: rgba(255,255,255,.2); --orca-ring: #8ab4ff; --orca-radius: 8px;
  --orca-font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
}
</style>
<script>
window.turntableWindow = true
;(() => {
  const key = ${JSON.stringify(key)}
  const listeners = new Map()
  let events
  function listen() {
    events = new EventSource('/events?key=' + encodeURIComponent(key))
    events.onmessage = (message) => {
      const { event, payload } = JSON.parse(message.data)
      for (const handler of listeners.get(event) ?? []) handler(payload)
    }
  }
  async function request(name, input) {
    const response = await fetch('/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Turntable-Key': key },
      body: JSON.stringify({ name, input })
    }).catch(() => {
      throw new Error('Lost touch with Orca. Open the window again from the Turntable panel.')
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(body.error || 'The Turntable plugin is not running.'), { code: body.code })
    return body.result
  }
  window.orca = {
    plugin: {
      request: (name, input) => request(name, input),
      on(event, handler) {
        if (!events) listen()
        if (!listeners.has(event)) listeners.set(event, new Set())
        listeners.get(event).add(handler)
        return { dispose: () => listeners.get(event)?.delete(handler) }
      }
    },
    storage: {
      get: (key) => request('web.storage.get', { key }),
      set: (key, value) => request('web.storage.set', { key, value })
    },
    settings: {
      get: (key) => request('web.settings.get', { key }),
      set: (key, value) => request('web.settings.set', { key, value }),
      onDidChange: () => ({ dispose() {} })
    },
    shell: { openExternal: async (url) => ({ opened: !!window.open(url, '_blank') }) }
  }
})()
</script>
<script type="module" src="/panel.js"></script>
</head><body></body></html>`
}

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  })
  response.end(body)
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('Too large.'))
        request.destroy()
      } else chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/** Starts the server on `port` (or any free port when it is taken) and answers its address. */
export async function startWindowServer(options: {
  port: number
  key: string
  handlers: Map<string, WindowHandler>
  log: (message: string) => void
}): Promise<WindowServer> {
  const clients = new Set<ServerResponse>()
  let origin = ''

  const server: Server = createServer((request, response) => {
    void route(request, response).catch((error: unknown) => {
      options.log(`Turntable window: ${(error as Error).message}`)
      if (!response.headersSent) send(response, 500, 'application/json', JSON.stringify({ error: 'Failed.' }))
    })
  })

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Only this address, so a website cannot reach the server through a name it controls.
    if (request.headers.host !== origin.replace('http://', '')) return send(response, 421, 'text/plain', 'Wrong host.')
    const url = new URL(request.url ?? '/', origin)
    if (request.method === 'GET' && url.pathname === '/') {
      if (url.searchParams.get('key') !== options.key) return send(response, 403, 'text/plain', 'This link has expired. Open the window again from the Turntable panel in Orca.')
      return send(response, 200, 'text/html; charset=utf-8', windowPage(options.key))
    }
    const file = request.method === 'GET' ? WEB_FILES[url.pathname.slice(1)] : undefined
    if (file !== undefined) return send(response, 200, 'text/javascript; charset=utf-8', file)
    if (request.method === 'GET' && url.pathname === '/events') {
      if (url.searchParams.get('key') !== options.key) return send(response, 403, 'text/plain', 'Forbidden.')
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      response.write(': connected\n\n')
      clients.add(response)
      request.on('close', () => clients.delete(response))
      return
    }
    if (request.method === 'POST' && url.pathname === '/rpc') {
      const from = request.headers.origin
      if (request.headers['x-turntable-key'] !== options.key || (from !== undefined && from !== origin)) {
        return send(response, 403, 'application/json', JSON.stringify({ error: 'Forbidden.' }))
      }
      const { name, input } = JSON.parse(await readBody(request)) as { name?: string; input?: unknown }
      const handler = typeof name === 'string' ? options.handlers.get(name) : undefined
      if (!handler) return send(response, 404, 'application/json', JSON.stringify({ error: `Unknown request: ${name}` }))
      try {
        const result = await handler((input ?? undefined) as never)
        return send(response, 200, 'application/json', JSON.stringify({ result: result ?? null }))
      } catch (error) {
        const failure = error as Error & { code?: string }
        return send(response, 500, 'application/json', JSON.stringify({ error: failure.message, code: failure.code }))
      }
    }
    send(response, 404, 'text/plain', 'Not found.')
  }

  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  const port = await listen(options.port).catch(() => listen(0))
  origin = `http://127.0.0.1:${port}`
  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(': still here\n\n')
  }, 25_000)

  return {
    url: `${origin}/?key=${encodeURIComponent(options.key)}`,
    broadcast(event, payload) {
      if (clients.size === 0) return
      const line = `data: ${JSON.stringify({ event, payload })}\n\n`
      for (const client of clients) client.write(line)
    },
    close() {
      clearInterval(heartbeat)
      for (const client of clients) client.end()
      clients.clear()
      server.close()
    }
  }
}
