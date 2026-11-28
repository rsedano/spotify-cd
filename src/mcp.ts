// A minimal MCP server over Streamable HTTP (JSON responses, no streaming): enough for agents to
// list and call the plugin's tools. No Orca, no Spotify here; src/worker.ts supplies the tools.
import { createServer, type IncomingMessage, type Server } from 'node:http'

export type JsonSchema = Record<string, unknown>
export type McpTool = {
  name: string
  description: string
  inputSchema: JsonSchema
  run(args: Record<string, unknown>): Promise<string>
}

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const BODY_LIMIT = 1_000_000

type RpcMessage = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
type RpcResponse = { jsonrpc: '2.0'; id: unknown } & (
  | { result: unknown }
  | { error: { code: number; message: string } }
)

/** Answers one JSON-RPC message; null for a notification. */
export async function handleRpc(
  message: RpcMessage,
  tools: McpTool[],
  server: { name: string; version: string }
): Promise<RpcResponse | null> {
  const id = message.id
  const isNotification = id === undefined || id === null
  const ok = (result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result })
  const error = (code: number, text: string): RpcResponse => ({
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message: text }
  })
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return error(-32600, 'Invalid request')
  }
  const params = (message.params ?? {}) as Record<string, unknown>

  switch (message.method) {
    case 'initialize': {
      const asked = String(params.protocolVersion ?? '')
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: server
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      })
    case 'tools/call': {
      const tool = tools.find((candidate) => candidate.name === params.name)
      if (!tool) return error(-32602, `Unknown tool: ${String(params.name)}`)
      try {
        const text = await tool.run((params.arguments ?? {}) as Record<string, unknown>)
        return ok({ content: [{ type: 'text', text }] })
      } catch (failure) {
        return ok({ content: [{ type: 'text', text: (failure as Error).message }], isError: true })
      }
    }
    default:
      if (isNotification) return null
      return error(-32601, `Method not found: ${message.method}`)
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(new Error('too large'))
        request.destroy()
      } else chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/** Serves the tools at http://127.0.0.1:<port>/mcp. Browsers are refused, so web pages cannot call it. */
export function startMcpServer(options: {
  port: number
  tools: McpTool[]
  info: { name: string; version: string }
  log: (message: string) => void
}): Server {
  const server = createServer(async (request, response) => {
    const send = (status: number, body?: unknown) => {
      response.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' })
      response.end(body === undefined ? undefined : JSON.stringify(body))
    }
    // A page in a browser always sends Origin; agents do not.
    if (request.headers.origin) return send(403)
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (path !== '/mcp') return send(404)
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await readBody(request))
    } catch {
      return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    }
    const batch = Array.isArray(parsed)
    const messages = (batch ? parsed : [parsed]) as RpcMessage[]
    const answers = (
      await Promise.all(messages.map((message) => handleRpc(message, options.tools, options.info)))
    ).filter((answer) => answer !== null)
    if (answers.length === 0) return send(202)
    send(200, batch ? answers : answers[0])
  })
  server.on('error', (error: NodeJS.ErrnoException) =>
    options.log(`MCP server on port ${options.port} failed: ${error.code ?? error.message}`)
  )
  server.listen(options.port, '127.0.0.1', () =>
    options.log(`MCP server listening on http://127.0.0.1:${options.port}/mcp`)
  )
  return server
}
