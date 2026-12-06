import test from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { KnowraOAuth, LoginRequired, ReauthorizationRequired } from '../src/oauth.ts'
import { KnowraBridge } from '../src/bridge.ts'
import { fixture, MemoryStore } from './fixture.ts'

function loginRequired(error: unknown): boolean {
  assert.ok(error instanceof LoginRequired)
  assert.match(error.message, /5 new Scout reports per day/)
  assert.match(error.message, /00:00 UTC/)
  assert.match(error.message, /Plugins → Knowra → Connect Knowra/)
  assert.match(error.message, /https:\/\/knowra\.app\/mcp#connect/)
  assert.doesNotMatch(error.message, /API key/i)
  return true
}

function reauthRequired(error: unknown): boolean {
  assert.ok(error instanceof ReauthorizationRequired)
  assert.match(error.message, /Digest and Research Focus/)
  assert.match(error.message, /Plugins → Knowra → Reconnect Knowra/)
  assert.match(error.message, /https:\/\/knowra\.app\/mcp#connect/)
  return true
}

test('native tool adapter: requires OAuth at ingress, exposes all 6 tools, refreshes on 401, and clears on disconnect', async t => {
  const server = await fixture()
  const store = new MemoryStore()
  const oauth = new KnowraOAuth(store, { resource: `${server.base}/mcp`, issuer: server.base })
  const definitions = new Map<string, ToolDefinition>()
  const ctx = {
    tools: { register: (definition: ToolDefinition) => {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    } },
    get: () => undefined,
  } as unknown as Context
  const bridge = new KnowraBridge(ctx, oauth, `${server.base}/mcp?s=dsh-plugin`)
  t.after(async () => { await bridge.dispose(); oauth.dispose(); await server.close() })

  await assert.rejects(bridge.connect(), loginRequired)
  assert.equal(bridge.state, 'connecting')
  assert.equal(definitions.size, 0)
  assert.deepEqual(server.stats.calls, [])
  assert.equal(server.stats.registrations, 0)

  const { authorizationUrl } = await oauth.start()
  await server.authorize(authorizationUrl)
  await bridge.connect()
  assert.equal(bridge.state, 'ready')
  assert.deepEqual([...definitions.keys()].sort(), [
    'mcp__knowra__get_digest',
    'mcp__knowra__get_research_focus',
    'mcp__knowra__get_scout',
    'mcp__knowra__get_usage',
    'mcp__knowra__search_papers',
    'mcp__knowra__set_research_focus',
  ])

  const exec = { signal: new AbortController().signal } as Parameters<ToolDefinition['execute']>[1]
  const call = (name: string) => definitions.get(`mcp__knowra__${name}`)!.execute({}, exec)
  assert.deepEqual(await call('search_papers'), { content: [{ type: 'text', text: 'papers' }] })
  assert.deepEqual(await call('get_usage'), { content: [{ type: 'text', text: '{"remaining":5}' }] })
  const digest = await call('get_digest') as { content: { type: string; text: string }[] }
  assert.match(digest.content[0].text, /delivered/)
  assert.doesNotMatch(digest.content[0].text, /generated/)
  assert.ok(await call('get_research_focus'))
  assert.ok(await call('set_research_focus'))
  assert.ok(server.stats.headers.includes('Bearer access-1'))

  server.accessTokens.clear()
  await Promise.all(Array.from({ length: 8 }, () => call('get_scout')))
  assert.equal(server.stats.refreshes, 1)
  assert.ok(server.stats.headers.includes('Bearer access-2'))

  await oauth.disconnect()
  await assert.rejects(call('search_papers'), loginRequired)
  await assert.rejects(call('get_scout'), loginRequired)
  await assert.rejects(call('get_digest'), loginRequired)
  await bridge.disconnect()
  assert.equal(definitions.size, 0)
})

test('insufficient_scope 403 on legacy grant triggers ReauthorizationRequired and recovers after reconnect', async t => {
  const server = await fixture()
  const store = new MemoryStore()
  const oauth = new KnowraOAuth(store, { resource: `${server.base}/mcp`, issuer: server.base })
  const definitions = new Map<string, ToolDefinition>()
  const ctx = {
    tools: { register: (definition: ToolDefinition) => {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    } },
    get: () => undefined,
  } as unknown as Context
  const bridge = new KnowraBridge(ctx, oauth, `${server.base}/mcp?s=dsh-plugin`)
  t.after(async () => { await bridge.dispose(); oauth.dispose(); await server.close() })

  server.setNextScope('scout:access usage:read offline_access')
  const first = await oauth.start()
  await server.authorize(first.authorizationUrl)
  await bridge.connect()

  const exec = { signal: new AbortController().signal } as Parameters<ToolDefinition['execute']>[1]
  const call = (name: string) => definitions.get(`mcp__knowra__${name}`)!.execute({}, exec)
  assert.deepEqual(await call('search_papers'), { content: [{ type: 'text', text: 'papers' }] })
  await assert.rejects(call('get_digest'), reauthRequired)
  await assert.rejects(call('get_research_focus'), reauthRequired)
  await assert.rejects(call('set_research_focus'), reauthRequired)
  assert.deepEqual(await oauth.state(), { status: 'connected', notice: 'reauth_required' })

  server.setNextScope(undefined)
  const upgraded = await oauth.start()
  await server.authorize(upgraded.authorizationUrl)
  assert.deepEqual(await oauth.state(), { status: 'connected', notice: null })
  assert.ok(await call('get_digest'))
  assert.ok(await call('get_research_focus'))
  assert.ok(await call('set_research_focus'))
})
