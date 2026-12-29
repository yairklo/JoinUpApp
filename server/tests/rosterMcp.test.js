const request = require('supertest');
const express = require('express');
jest.mock('../lib/prisma', () => ({ prisma: {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../utils/auth', () => ({
  clerkClient: { users: { getUser: jest.fn() } },
  getClerkUserCached: jest.fn(),
  mapAuthenticatedUser: jest.fn(),
}));
const { mount, validateGrant, extractScopes } = require('../mcp/mount');
const actions = require('../services/rosterActions');
const roster = require('../services/roster');
const app = express();
mount(app, () => null, {
  MCP_PUBLIC_URL: 'https://api.example/mcp',
  MCP_CLIENT_IDS: 'host',
  MCP_ISSUER: 'https://issuer.example',
  MCP_JWKS_URL: 'https://issuer.example/jwks',
});
function rpc(method, params) {
  return request(app)
    .post('/mcp')
    .set('Host', 'api.example')
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params });
}
test('discovery and auth challenge agree', async () => {
  const metadata = await request(app).get('/.well-known/oauth-protected-resource/mcp').expect(200);
  expect(metadata.body.resource).toBe('https://api.example/mcp');
  await rpc('tools/call', { name: 'add_players', arguments: {} })
    .expect(401)
    .expect('www-authenticate', /oauth-protected-resource/)
    .expect('www-authenticate', /scope="joinup:read joinup:write"/);
});
test('initialize and list are stateless', async () => {
  const init = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  }).expect(200);
  expect(init.body.result.serverInfo.name).toBe('joinup');
  const list = await rpc('tools/list', {}).expect(200);
  expect(list.body.result.tools.map((t) => t.name)).toEqual(
    expect.arrayContaining(['find_games', 'create_game_with_roster', 'request_claim', 'set_teams']),
  );
});
test('reject untrusted origins, invalid Host, bad methods, non-JSON, batches, malformed and oversized JSON', async () => {
  await rpc('tools/list', {}).set('Origin', 'https://evil.example').expect(403);
  await request(app)
    .post('/mcp')
    .set('Host', 'evil.example')
    .set('Content-Type', 'application/json')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    .expect(403);
  await request(app)
    .get('/mcp')
    .set('Host', 'api.example')
    .expect(405)
    .expect('allow', 'POST, OPTIONS');
  await request(app)
    .post('/mcp')
    .set('Host', 'api.example')
    .set('Content-Type', 'text/plain')
    .send('hello')
    .expect(415);
  await request(app)
    .post('/mcp')
    .set('Host', 'api.example')
    .set('Content-Type', 'application/json')
    .send([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }])
    .expect(400);
  const badJson = await request(app)
    .post('/mcp')
    .set('Host', 'api.example')
    .set('Content-Type', 'application/json')
    .send('{"broken":')
    .expect(400)
    .expect('cache-control', 'no-store');
  expect(badJson.body).toEqual({ error: 'INVALID_JSON' });
  const tooLarge = await request(app)
    .post('/mcp')
    .set('Host', 'api.example')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', pad: 'x'.repeat(100 * 1024) }))
    .expect(413)
    .expect('cache-control', 'no-store');
  expect(tooLarge.body).toEqual({ error: 'PAYLOAD_TOO_LARGE' });
  await rpc('tools/call', { name: 'find_games' }).set('Authorization', 'Bearer bad').expect(401);
});
test('grant pinned to the host, scopes fallback, and trimmed sub/client_id', () => {
  const grant = { sub: 'u', client_id: 'host', scope: 'joinup:read' };
  expect(validateGrant(grant, ['host'])).toEqual({ id: 'u', write: false });
  expect(() => validateGrant(grant, ['other'])).toThrow();
  expect(extractScopes({ scp: ['joinup:read', 'joinup:write'] })).toEqual(['joinup:read', 'joinup:write']);
  expect(extractScopes({ scp: null, scope: 'joinup:read joinup:write' })).toEqual(['joinup:read', 'joinup:write']);
  expect(extractScopes({ scp: [], scope: 'joinup:read' })).toEqual(['joinup:read']);
  expect(validateGrant({ sub: ' u ', client_id: 'dyn', scp: ['joinup:read', 'joinup:write'] })).toEqual({
    id: 'u',
    write: true,
  });
  for (const bad of [
    { sub: '   ', client_id: 'host', scope: 'joinup:read' },
    { sub: '', client_id: 'host', scope: 'joinup:read' },
    { sub: 'u', client_id: '', scope: 'joinup:read' },
    { sub: 'u', client_id: '   ', scope: 'joinup:read' },
    { sub: 'u', scope: 'joinup:read' },
    { sub: 'u', client_id: 'host', scope: 'profile email' },
  ]) {
    expect(() => validateGrant(bad, [])).toThrow();
  }
});
test('closed inputs reject actor spoofing, ambiguous names and missing idempotency keys', () => {
  const schema = actions.schema('add_players');
  const input = { gameId: 'g', players: [{ name: 'guest' }], idempotencyKey: crypto.randomUUID() };
  expect(schema.parse(input)).toEqual(input);
  for (const x of [
    { userId: 'fake' },
    { players: [{ friendId: 'a', name: 'b' }] },
    { idempotencyKey: undefined },
  ])
    expect(() => schema.parse({ ...input, ...x })).toThrow();
});
test('rosterActions.error maps P2025 and preserves httpError statuses without leaking messages', () => {
  expect(actions.error({ code: 'P2025', message: 'secret record' })).toEqual({ code: 'NOT_FOUND' });
  expect(actions.error({ status: 400, message: 'bad' })).toEqual({ code: 'INVALID_INPUT' });
  expect(actions.error({ status: 401, message: 'no auth' })).toEqual({ code: 'UNAUTHORIZED' });
  expect(actions.error({ status: 403, message: 'denied' })).toEqual({ code: 'FORBIDDEN' });
  expect(actions.error({ status: 404, message: 'missing' })).toEqual({ code: 'NOT_FOUND' });
  expect(actions.error({ status: 409, message: 'conflict' })).toEqual({ code: 'CONFLICT' });
  expect(actions.error(new Error('postgres://user:pass@host/db'))).toEqual({ code: 'OPERATION_FAILED' });
});
test('batch capacity failure precedes all writes', async () => {
  const tx = { participation: { count: async () => 4, create: jest.fn() } };
  await expect(
    roster.insertPlayers(tx, { id: 'g', maxPlayers: 5 }, 'owner', [{ name: 'a' }, { name: 'b' }]),
  ).rejects.toMatchObject({ reason: 'FULL' });
  expect(tx.participation.create).not.toHaveBeenCalled();
});
test('anonymous guest names are never linked by equality', async () => {
  const create = jest.fn().mockResolvedValue({ id: 'p' });
  await roster.insertPlayers(
    { participation: { count: async () => 0, create } },
    { id: 'g', maxPlayers: 1 },
    'owner',
    [{ name: 'Dan' }],
  );
  expect(create).toHaveBeenCalledWith({ data: { gameId: 'g', guest: { create: { name: 'Dan' } } } });
});
test('OAuth subject is the actor, jwtVerify options are enforced, getClerkUserCached is used, and errors are redacted', async () => {
  const { jwtVerify } = require('jose');
  const { getClerkUserCached, mapAuthenticatedUser } = require('../utils/auth');
  jwtVerify.mockResolvedValue({
    protectedHeader: { typ: 'at+jwt' },
    payload: { sub: 'account', client_id: 'host', scope: 'joinup:read' },
  });
  getClerkUserCached.mockResolvedValue({ id: 'account' });
  mapAuthenticatedUser.mockImplementation((id) => ({ id, isBanned: false }));
  const invoke = jest.spyOn(actions, 'invoke').mockResolvedValue({ groups: [] });
  try {
    const res = await rpc('tools/call', { name: 'list_groups', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(200);
    expect(res.body.result.structuredContent).toEqual({ groups: [] });
    expect(jwtVerify).toHaveBeenCalledWith(
      'fixture',
      undefined,
      expect.objectContaining({
        issuer: 'https://issuer.example',
        audience: 'https://api.example/mcp',
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['exp', 'iat', 'sub'],
      }),
    );
    expect(getClerkUserCached).toHaveBeenCalledWith('account');
    expect(invoke).toHaveBeenCalledWith('list_groups', {}, expect.objectContaining({ id: 'account' }), null);
    await rpc('tools/call', { name: 'add_players', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(403);
    await rpc('tools/call', { name: 'cancel_game', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(403);
    expect(invoke).toHaveBeenCalledTimes(1);

    jwtVerify.mockResolvedValueOnce({
      protectedHeader: { typ: 'at+jwt' },
      payload: { sub: 'account', client_id: 'host', scope: 'joinup:read joinup:write' },
    });
    invoke.mockRejectedValueOnce(Object.assign(new Error('private'), { reason: 'SUCCESSOR_REQUIRED' }));
    const leave = await rpc('tools/call', {
      name: 'leave_game',
      arguments: { gameId: 'g', confirm: true, idempotencyKey: crypto.randomUUID() },
    }).set('Authorization', 'Bearer fixture').expect(200);
    expect(leave.body.result.content[0].text).toMatch(/^SUCCESSOR_REQUIRED: .*cancel_game/);
    expect(leave.body.result.content[0].text).not.toContain('private');

    // Tool error redaction: never leak raw exception message
    invoke.mockRejectedValueOnce(new Error('sensitive internal stack/connection details'));
    const failedTool = await rpc('tools/call', { name: 'list_groups', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(200);
    expect(failedTool.body.result.isError).toBe(true);
    expect(failedTool.body.result.content).toEqual([{ type: 'text', text: 'OPERATION_FAILED' }]);
    expect(JSON.stringify(failedTool.body)).not.toContain('sensitive');

    // Clerk lookup failure -> 503
    getClerkUserCached.mockRejectedValueOnce(new Error('Clerk unreachable'));
    await rpc('tools/call', { name: 'list_groups', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(503);

    // Banned user -> 403
    mapAuthenticatedUser.mockReturnValue({ id: 'account', isBanned: true });
    await rpc('tools/call', { name: 'find_games', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(403);
  } finally {
    invoke.mockRestore();
    jwtVerify.mockReset();
    getClerkUserCached.mockReset();
  }
});
test('Clerk OAuth compatibility: scp/scope fallback, application/at+jwt, DCR, rejects bad claims and upstream 502', async () => {
  const { jwtVerify } = require('jose');
  const { getClerkUserCached, mapAuthenticatedUser } = require('../utils/auth');
  const dcrApp = express();
  mount(dcrApp, () => null, {
    MCP_PUBLIC_URL: 'https://api.example/mcp',
    MCP_ISSUER: 'https://clerk.example/',
    MCP_ALLOWED_ORIGINS: 'https://chatgpt.com, https://claude.ai',
  });
  const dcrRpc = (method, params) =>
    request(dcrApp)
      .post('/mcp')
      .set('Host', 'api.example:443')
      .set('Origin', 'https://claude.ai')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method, params });

  const meta = await request(dcrApp).get('/.well-known/oauth-protected-resource/mcp').expect(200);
  expect(meta.body.authorization_servers).toEqual(['https://clerk.example']);
  await request(dcrApp).options('/.well-known/oauth-protected-resource/mcp').expect(204);

  const origFetch = global.fetch;
  global.fetch = jest.fn();
  const invoke = jest.spyOn(actions, 'invoke').mockResolvedValue({ groups: [] });
  getClerkUserCached.mockResolvedValue({ id: 'user_clerk_1' });
  mapAuthenticatedUser.mockReturnValue({ id: 'user_clerk_1', isBanned: false });
  try {
    // Upstream failure on /.well-known/oauth-authorization-server -> 502 (not cached)
    global.fetch.mockResolvedValueOnce({ ok: false, status: 503 });
    await request(dcrApp).get('/.well-known/oauth-authorization-server').expect(502);

    // Subsequent upstream success -> 200
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        issuer: 'https://clerk.example',
        authorization_endpoint: 'https://clerk.example/oauth/authorize',
        token_endpoint: 'https://clerk.example/oauth/token',
      }),
    });
    const authServerMeta = await request(dcrApp).get('/.well-known/oauth-authorization-server').expect(200);
    expect(authServerMeta.body.authorization_endpoint).toBe('https://clerk.example/oauth/authorize');

    // Reject invalid typ, missing typ, empty client_id, whitespace sub, missing joinup:read
    for (const badToken of [
      { protectedHeader: { typ: 'JWT' }, payload: { sub: 'user_clerk_1', client_id: 'dyn_1', scp: ['joinup:read'] } },
      { protectedHeader: {}, payload: { sub: 'user_clerk_1', client_id: 'dyn_1', scp: ['joinup:read'] } },
      { protectedHeader: { typ: 'at+jwt' }, payload: { sub: 'user_clerk_1', client_id: '', scp: ['joinup:read'] } },
      { protectedHeader: { typ: 'at+jwt' }, payload: { sub: '   ', client_id: 'dyn_1', scp: ['joinup:read'] } },
      { protectedHeader: { typ: 'at+jwt' }, payload: { sub: 'user_clerk_1', client_id: 'dyn_1', scp: ['profile'] } },
    ]) {
      jwtVerify.mockResolvedValueOnce(badToken);
      await dcrRpc('tools/call', { name: 'list_groups', arguments: {} })
        .set('Authorization', 'Bearer bad-claims-jwt')
        .expect(401);
    }

    // Clerk OAuth JWT with application/at+jwt + scp: [] falling back to scope + dynamic client_id succeeds
    jwtVerify.mockResolvedValueOnce({
      protectedHeader: { typ: 'application/at+jwt' },
      payload: {
        sub: 'user_clerk_1',
        client_id: 'dyn_claude_client',
        scp: [],
        scope: 'joinup:read joinup:write',
      },
    });
    await dcrRpc('tools/call', { name: 'list_groups', arguments: {} })
      .set('Authorization', 'Bearer clerk-oauth-jwt')
      .expect(200);
    expect(invoke).toHaveBeenCalledWith(
      'list_groups',
      {},
      expect.objectContaining({ id: 'user_clerk_1' }),
      null,
    );
  } finally {
    global.fetch = origFetch;
    invoke.mockRestore();
    jwtVerify.mockReset();
    getClerkUserCached.mockReset();
  }
});
test('MCP_REQUIRE_AUTH=true challenges unauthenticated initialize with WWW-Authenticate scopes', async () => {
  const strictApp = express();
  mount(strictApp, () => null, {
    MCP_PUBLIC_URL: 'https://api.example/mcp',
    MCP_ISSUER: 'https://clerk.example',
    MCP_REQUIRE_AUTH: 'true',
  });
  await request(strictApp)
    .post('/mcp')
    .set('Host', 'api.example')
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    .expect(401)
    .expect('www-authenticate', /scope="joinup:read joinup:write"/);
});

test('Apps resources are self-contained RTL documents with restrictive CSP and matching tool templates', async () => {
  const { resources } = (await rpc('resources/list', {}).expect(200)).body.result;
  const { tools } = (await rpc('tools/list', {}).expect(200)).body.result;
  expect(resources).toHaveLength(3);
  for (const [view, names] of Object.entries({
    games: ['find_games'],
    roster: ['get_roster', 'create_game_with_roster', 'add_players', 'remove_players'],
    teams: ['generate_teams', 'set_teams'],
  })) {
    const uri = 'ui://joinup/' + view + '-v1.html';
    const entry = resources.find((r) => r.uri === uri);
    expect(entry.mimeType).toBe('text/html;profile=mcp-app');
    const [doc] = (await rpc('resources/read', { uri }).expect(200)).body.result.contents;
    expect(doc._meta.ui.csp).toEqual({
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });
    expect(doc._meta).toEqual(entry._meta);
    expect(doc.text).toContain('<html lang="he" dir="rtl">');
    expect(doc.text).toContain("default-src 'none'");
    for (const tag of ['script', 'style']) {
      const source = doc.text.split('<' + tag + '>')[1].split('</' + tag + '>')[0];
      expect(doc.text).toContain(
        "'sha256-" + require('crypto').createHash('sha256').update(source).digest('base64') + "'",
      );
    }
    expect(doc.text).not.toMatch(/innerHTML|document\.write|fetch\(|<script src|base64,|Bearer |eyJ/);
    for (const name of names) {
      const meta = tools.find((t) => t.name === name)._meta;
      expect(meta.ui.resourceUri).toBe(uri);
      expect(meta['openai/outputTemplate']).toBe(uri);
      expect(meta.securitySchemes).toBeDefined();
    }
  }
});
test('Apps keep text and structured fallback lean and isolate widget-only claim delivery', async () => {
  require('jose').jwtVerify.mockResolvedValue({
    protectedHeader: { typ: 'at+jwt' },
    payload: { sub: 'account', client_id: 'host', scope: 'joinup:read joinup:write' },
  });
  const auth = require('../utils/auth');
  auth.getClerkUserCached.mockResolvedValue({ id: 'account' });
  auth.mapAuthenticatedUser.mockImplementation((id) => ({ id, isBanned: false }));
  const invoke = jest.spyOn(actions, 'invoke');
  const secret = 'eyJheader.eyJpayload.signature';
  const gameId = 'g',
    version = 'v',
    idempotencyKey = require('crypto').randomUUID();
  const teams = ['A', 'B'].map((name) => ({ name, color: '#123456', participantIds: [name] }));
  const malicious = '<img src=x onerror=alert(1)>';
  const extra = { token: secret, image: 'data:image/png;base64,abc', user: { email: 'private@example.org' } };
  const call = async (name, args, data) => {
    invoke.mockResolvedValueOnce({ ...data, ...extra });
    return (
      await rpc('tools/call', { name, arguments: args })
        .set('Authorization', 'Bearer ' + secret)
        .expect(200)
    ).body.result;
  };
  try {
    for (const [name, args, data, expected] of [
      [
        'find_games',
        {},
        { items: [{ id: gameId, title: malicious, fieldName: secret, ...extra }], nextOffset: null },
        { items: [{ id: gameId, title: malicious }], nextOffset: null },
      ],
      [
        'get_roster',
        { gameId },
        { players: [{ guest: true, name: malicious, ...extra }, { name: 'private@example.org' }], teams: [] },
        { gameId, players: [{ guest: true, name: malicious }, { name: 'משתמש' }], teams: [] },
      ],
      [
        'generate_teams',
        { gameId, count: 2 },
        { version, teams, preview: true },
        { gameId, version, teams, preview: true },
      ],
      ['set_teams', { gameId, version, teams, idempotencyKey }, { updated: true }, { gameId, updated: true }],
    ]) {
      const result = await call(name, args, data);
      expect(result.structuredContent).toEqual(expected);
      expect(JSON.parse(result.content[0].text)).toEqual(expected);
      expect(JSON.stringify(result)).not.toMatch(/eyJ|base64|private@/);
    }
    const href = 'https://join-up-app.vercel.app/claim#gameId=g&participantId=p&token=' + 'a'.repeat(43);
    const link = await call(
      'create_claim_link',
      { gameId, participantId: 'p', idempotencyKey, delivery: 'widget' },
      { href },
    );
    expect(link._meta['joinup/claimLink']).toBe(href);
    expect(link.structuredContent).toEqual({ created: true });
    expect(link.content[0].text).not.toContain(href);
  } finally {
    invoke.mockRestore();
  }
});

describe('tool input contract (kept across zod major versions)', () => {
  const key = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const parse = (op, args) => actions.schema(op).safeParse({ gameId: 'g', ...args }).success;
  test.each([
    ['2026-01-01T10:00:00Z', true],
    ['2026-01-01T10:00:00.123+02:00', true],
    ['2026-01-01T10:00+02:00', true],
    ['2026-01-01T10:00:00+0200', true],
    ['2026-01-01T10:00:00', false],
    ['2026-02-30T10:00:00Z', false],
    ['2026-01-01T25:00:00Z', false],
    ['tomorrow', false],
  ])('start %s -> %s', (start, ok) => {
    expect(parse('update_game', { start, idempotencyKey: key })).toBe(ok);
    if (ok) expect(Number.isNaN(new Date(start).getTime())).toBe(false);
  });
  test('any UUID-shaped idempotency key is accepted, anything else is not', () => {
    expect(parse('join_game', { idempotencyKey: '11111111-2222-3333-4444-555555555555' })).toBe(true);
    expect(parse('join_game', { idempotencyKey: 'abc' })).toBe(false);
    expect(parse('join_game', {})).toBe(false);
  });
  test('every tool publishes a closed object schema, and bad input is a readable tool error', async () => {
    const { tools } = (await rpc('tools/list', {}).expect(200)).body.result;
    expect(tools).toHaveLength(actions.operations().length);
    for (const { inputSchema } of tools) expect(inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    const update = tools.find((t) => t.name === 'update_game').inputSchema;
    expect(update.required.sort()).toEqual(['gameId', 'idempotencyKey']);
    expect(update.properties.start).toMatchObject({ type: 'string', format: 'date-time' });
    const { result } = (await rpc('tools/call', { name: 'find_games', arguments: { limit: 99, bogus: 1 } }).expect(200)).body;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Invalid arguments for tool find_games.*limit/s);
    let thrown;
    try { actions.schema('join_game').parse({}); } catch (e) { thrown = e; }
    expect(actions.error(thrown)).toEqual({ code: 'INVALID_INPUT' });
  });
});
