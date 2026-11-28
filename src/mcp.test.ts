import { assert, test } from 'orca/testing'
import { handleRpc, type McpTool } from './mcp'

const info = { name: 'test', version: '1' }
const echo: McpTool = {
  name: 'echo',
  description: 'Echoes',
  inputSchema: { type: 'object' },
  run: async (args) => {
    if (args.fail) throw new Error('boom')
    return String(args.text)
  }
}

test('answers initialize with a version it supports', async () => {
  const answer = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, [], info)
  assert.equal((answer as any).result.protocolVersion, '2025-11-25')
})

test('calls a tool, and reports a failing tool as a tool error', async () => {
  const ok = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } }, [echo], info)
  assert.deepEqual((ok as any).result, { content: [{ type: 'text', text: 'hi' }] })
  const bad = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { fail: true } } }, [echo], info)
  assert.equal((bad as any).result.isError, true)
})

test('notifications get no answer; unknown methods get an error', async () => {
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, [], info), null)
  const answer = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'nope' }, [], info)
  assert.equal((answer as any).error.code, -32601)
})
