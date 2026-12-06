import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import type { Grant, GrantStore } from '../src/oauth.ts'

export class MemoryStore implements GrantStore {
  grant?: Grant
  private queue = Promise.resolve()
  async read() { await this.queue; return this.grant ? structuredClone(this.grant) : undefined }
  async modify(change: (grant: Grant | undefined) => Promise<Grant | undefined>) {
    const work = this.queue.then(async () => {
      const grant = await change(this.grant ? structuredClone(this.grant) : undefined)
      this.grant = grant ? JSON.parse(JSON.stringify(grant)) : undefined
    })
    this.queue = work.catch(() => {})
    await work
  }
  async remove() { await this.modify(async () => undefined) }
}

const ALL_SCOPES = ['scout:access', 'usage:read', 'digest:read', 'research_focus:read', 'research_focus:write', 'offline_access']
const TOOL_SCOPES: Record<string, string | undefined> = {
  search_papers: undefined,
  get_scout: 'scout:access',
  get_usage: 'usage:read',
  get_digest: 'digest:read',
  get_research_focus: 'research_focus:read',
  set_research_focus: 'research_focus:write',
}

export async function fixture(options: { separateIssuer?: boolean } = {}) {
  let base = ''
  let issuer = ''
  let authorizationServer: Server | undefined
  let tokenId = 0
  const clients = new Map<string, { redirect_uris: string[] }>()
  const codes = new Map<string, { challenge: string; redirect: string; scope: string }>()
  const refreshTokens = new Map<string, string>()
  const accessTokens = new Map<string, string>()
  const stats = { registrations: 0, wrongOriginRegistrations: 0, exchanges: 0, refreshes: 0, revocations: 0, calls: [] as string[], headers: [] as string[] }
  let revokeAvailable = true
  let refreshAvailable = true
  let resourceMetadataAvailable = true
  let nextScope: string | undefined
  const token = (grantedScope?: string) => {
    tokenId++
    const scope = nextScope ?? grantedScope ?? ALL_SCOPES.join(' ')
    const access_token = `access-${tokenId}`, refresh_token = `refresh-${tokenId}`
    accessTokens.set(access_token, scope); refreshTokens.set(refresh_token, scope)
    return { access_token, refresh_token, token_type: 'Bearer', expires_in: 600, scope }
  }
  const server = createServer((req, res) => { void handle(req, res).catch(() => { res.writeHead(500); res.end() }) })
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, base)
    stats.headers.push(String(req.headers.authorization ?? ''))
    const json = (value: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp' || url.pathname === '/.well-known/oauth-protected-resource') {
      if (!resourceMetadataAvailable) { json({ error: 'temporarily_unavailable' }, 503); return }
      json({ resource: `${base}/mcp`, authorization_servers: [issuer], scopes_supported: ALL_SCOPES }); return
    }
    if (options.separateIssuer && req.headers.host === new URL(base).host && url.pathname !== '/mcp') {
      if (url.pathname === '/register' && req.method === 'POST') stats.wrongOriginRegistrations++
      json({ error: 'not_found' }, 404); return
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/register`, revocation_endpoint: `${issuer}/oauth/revoke`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true,
        scopes_supported: ALL_SCOPES }); return
    }
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    if (url.pathname === '/register') {
      const metadata = JSON.parse(body)
      if (metadata.token_endpoint_auth_method !== 'none') { json({ error: 'invalid_client_metadata' }, 400); return }
      const id = `client-${++stats.registrations}`
      clients.set(id, metadata)
      json({ ...metadata, client_id: id }, 201); return
    }
    if (url.pathname === '/authorize') {
      const redirect = url.searchParams.get('redirect_uri')!
      if (!clients.has(url.searchParams.get('client_id')!) || url.searchParams.get('code_challenge_method') !== 'S256') {
        json({ error: 'invalid_request' }, 400); return
      }
      const code = `code-${codes.size + 1}`
      codes.set(code, { challenge: url.searchParams.get('code_challenge')!, redirect, scope: url.searchParams.get('scope') ?? ALL_SCOPES.join(' ') })
      const callback = new URL(redirect)
      callback.searchParams.set('state', url.searchParams.get('state')!)
      callback.searchParams.set('code', code)
      callback.searchParams.set('iss', issuer)
      res.writeHead(302, { Location: callback.href }); res.end(); return
    }
    if (url.pathname === '/token') {
      const params = new URLSearchParams(body)
      if (params.get('resource') !== `${base}/mcp`) { json({ error: 'invalid_target' }, 400); return }
      if (params.get('grant_type') === 'authorization_code') {
        const code = codes.get(params.get('code')!)
        const challenge = createHash('sha256').update(params.get('code_verifier') ?? '').digest('base64url')
        if (!code || code.challenge !== challenge || code.redirect !== params.get('redirect_uri')) { json({ error: 'invalid_grant' }, 400); return }
        codes.delete(params.get('code')!); stats.exchanges++; json(token(code.scope)); return
      }
      if (params.get('grant_type') === 'refresh_token') {
        if (!refreshAvailable) { json({ error: 'temporarily_unavailable' }, 503); return }
        const old = params.get('refresh_token')!
        const oldScope = refreshTokens.get(old)
        if (!oldScope) { json({ error: 'invalid_grant' }, 400); return }
        refreshTokens.delete(old)
        stats.refreshes++; json(token(oldScope)); return
      }
    }
    if (url.pathname === '/oauth/revoke') {
      if (!revokeAvailable) { json({ error: 'temporarily_unavailable' }, 503); return }
      stats.revocations++; refreshTokens.delete(new URLSearchParams(body).get('token')!); json({}); return
    }
    if (url.pathname === '/mcp') {
      if (req.method === 'GET' || req.method === 'DELETE') { res.writeHead(405); res.end(); return }
      const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
      const grantedScope = accessTokens.get(bearer)
      if (!grantedScope) {
        res.writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }); res.end(); return
      }
      const request = JSON.parse(body)
      const id = request.id
      if (id === undefined) { res.writeHead(202); res.end(); return }
      let result: unknown
      if (request.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'knowra-test', version: '0.10.0' } }
      else if (request.method === 'tools/list') result = {
        tools: ['search_papers', 'get_scout', 'get_usage', 'get_digest', 'get_research_focus', 'set_research_focus']
          .map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
      }
      else if (request.method === 'tools/call') {
        const name = request.params.name as string
        const requiredScope = TOOL_SCOPES[name]
        const scopes = new Set(grantedScope.split(/\s+/).filter(Boolean))
        if (requiredScope && !scopes.has(requiredScope)) {
          res.writeHead(403, {
            'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${requiredScope}", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
          })
          res.end(); return
        }
        stats.calls.push(name)
        const payload = name === 'get_usage'
          ? '{"remaining":5}'
          : name === 'get_digest'
            ? '{"kind":"personal","status":"pending_first_issue","cadences":[],"hint":"Research focus is saved; your first personal digest has not been delivered yet."}'
            : name === 'get_research_focus' || name === 'set_research_focus'
              ? '{"scope":"LLM agents","preferences":"Eval harnesses","cadences":["weekly","monthly"],"saved_at":"2026-12-06T03:40:00Z","mcp_set_remaining":1,"mcp_set_resets_at":"2027-01-01T00:00:00Z"}'
              : 'papers'
        result = { content: [{ type: 'text', text: payload }] }
      } else { json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }); return }
      json({ jsonrpc: '2.0', id, result }); return
    }
    json({ error: 'not_found' }, 404)
  }
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  base = `http://127.0.0.1:${address.port}`
  issuer = base
  if (options.separateIssuer) {
    authorizationServer = createServer((req, res) => { void handle(req, res).catch(() => { res.writeHead(500); res.end() }) })
    await new Promise<void>(resolve => authorizationServer!.listen(0, '127.0.0.1', resolve))
    issuer = `http://127.0.0.1:${(authorizationServer.address() as { port: number }).port}`
  }
  return {
    base, issuer, stats, refreshTokens, accessTokens,
    setResourceMetadataAvailable: (value: boolean) => { resourceMetadataAvailable = value },
    setRevokeAvailable: (value: boolean) => { revokeAvailable = value },
    setRefreshAvailable: (value: boolean) => { refreshAvailable = value },
    setNextScope: (value: string | undefined) => { nextScope = value },
    async authorize(url: string) {
      const response = await fetch(url, { redirect: 'manual' })
      const callback = response.headers.get('location')
      if (!callback) throw new Error('No callback')
      return fetch(callback)
    },
    async close() {
      await Promise.all((authorizationServer ? [server, authorizationServer] : [server]).map(async instance => {
        instance.closeAllConnections(); await new Promise<void>(resolve => instance.close(() => resolve()))
      }))
    },
  }
}
