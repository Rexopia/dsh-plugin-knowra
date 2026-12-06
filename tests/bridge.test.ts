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

function createMockTimers() {
  let nextId = 1
  const scheduled: { id: number; delay: number; fn: () => void; cancelled: boolean }[] = []
  const setTimer = (fn: () => void, ms: number) => {
    const entry = { id: nextId++, delay: ms, fn, cancelled: false }
    scheduled.push(entry)
    return { id: entry.id, unref() {} } as unknown as ReturnType<typeof setTimeout>
  }
  const clearTimer = (timer: ReturnType<typeof setTimeout>) => {
    const id = (timer as unknown as { id: number }).id
    const entry = scheduled.find(item => item.id === id)
    if (entry) entry.cancelled = true
  }
  return { scheduled, setTimer, clearTimer }
}

test('bridge retries with capped exponential backoff, jitter, and reset rules', async t => {
  const server = await fixture()
  const store = new MemoryStore()
  let failMcp = false
  const oauth = new KnowraOAuth(store, {
    resource: `${server.base}/mcp`,
    issuer: server.base,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (failMcp && url.pathname === '/mcp') {
        return new Response('service unavailable', { status: 503 })
      }
      return fetch(input, init)
    },
  })
  const ctx = {
    tools: { register: () => () => {} },
    get: () => undefined,
  } as unknown as Context

  const { authorizationUrl } = await oauth.start()
  await server.authorize(authorizationUrl)

  const timers = createMockTimers()
  let now = 1_000
  const bridge = new KnowraBridge(ctx, oauth, `${server.base}/mcp?s=dsh-plugin`, {
    random: () => 0.5,
    now: () => now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  t.after(async () => { await bridge.dispose(); oauth.dispose(); await server.close() })

  failMcp = true
  for (let i = 0; i < 8; i++) {
    await assert.rejects(bridge.connect(), /Knowra MCP is unavailable/)
  }
  assert.deepEqual(
    timers.scheduled.map(entry => entry.delay),
    [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000],
  )
  // Calling connect() without resetBackoff cancels the previous timer but keeps the backoff level.
  assert.equal(timers.scheduled[6].cancelled, true)
  assert.equal(timers.scheduled[7].cancelled, false)

  // Reauthorization (resetBackoff: true) cancels the pending timer and resets backoff to 5s.
  await assert.rejects(bridge.connect({ resetBackoff: true }), /Knowra MCP is unavailable/)
  assert.equal(timers.scheduled[7].cancelled, true)
  assert.equal(timers.scheduled[8].delay, 5_000)

  // Recover connection, then simulate a flapping disconnect (< 30s): backoff must NOT reset.
  failMcp = false
  const client1 = await bridge.connect()
  assert.equal(bridge.state, 'ready')
  now += 5_000
  await client1.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(timers.scheduled[9].delay, 10_000)

  // Recover again, stay connected >= 30s, then disconnect: backoff MUST reset to 5s.
  const client2 = await bridge.connect()
  assert.equal(bridge.state, 'ready')
  now += 35_000
  await client2.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(timers.scheduled[10].delay, 5_000)
})

test('bridge applies +-20% jitter to retry delays', async t => {
  const server = await fixture()
  const store = new MemoryStore()
  const oauth = new KnowraOAuth(store, {
    resource: `${server.base}/mcp`,
    issuer: server.base,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname === '/mcp') return new Response('unavailable', { status: 503 })
      return fetch(input, init)
    },
  })
  const ctx = { tools: { register: () => () => {} }, get: () => undefined } as unknown as Context
  const { authorizationUrl } = await oauth.start()
  await server.authorize(authorizationUrl)

  const timers = createMockTimers()
  const samples = [0, 1]
  let idx = 0
  const bridge = new KnowraBridge(ctx, oauth, `${server.base}/mcp?s=dsh-plugin`, {
    random: () => samples[idx++] ?? 0.5,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  t.after(async () => { await bridge.dispose(); oauth.dispose(); await server.close() })

  await assert.rejects(bridge.connect(), /Knowra MCP is unavailable/)
  await assert.rejects(bridge.connect(), /Knowra MCP is unavailable/)
  assert.deepEqual(timers.scheduled.map(entry => entry.delay), [4_000, 12_000])
})

test('bridge does not schedule retries when connect hits 403 forbidden', async t => {
  const server = await fixture()
  const store = new MemoryStore()
  const oauth = new KnowraOAuth(store, {
    resource: `${server.base}/mcp`,
    issuer: server.base,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname === '/mcp') {
        return new Response('forbidden', {
          status: 403,
          headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="digest:read"' },
        })
      }
      return fetch(input, init)
    },
  })
  const ctx = { tools: { register: () => () => {} }, get: () => undefined } as unknown as Context
  const { authorizationUrl } = await oauth.start()
  await server.authorize(authorizationUrl)

  const timers = createMockTimers()
  const bridge = new KnowraBridge(ctx, oauth, `${server.base}/mcp?s=dsh-plugin`, {
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  t.after(async () => { await bridge.dispose(); oauth.dispose(); await server.close() })

  await assert.rejects(bridge.connect(), reauthRequired)
  assert.equal(bridge.state, 'connecting')
  assert.equal(timers.scheduled.length, 0)
  assert.deepEqual(await oauth.state(), { status: 'connected', notice: 'reauth_required' })
})
