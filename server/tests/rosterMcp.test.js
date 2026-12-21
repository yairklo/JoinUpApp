const request = require('supertest');
const express = require('express');
jest.mock('../lib/prisma', () => ({ prisma: {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../utils/auth', () => ({
  clerkClient: { users: { getUser: jest.fn() } },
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
test('reject untrusted origins and invalid supplied credentials even for guest reads', async () => {
  await rpc('tools/list', {}).set('Origin', 'https://evil.example').expect(403);
  await rpc('tools/call', { name: 'find_games' }).set('Authorization', 'Bearer bad').expect(401);
});
test('grant pinned to the host and scopes', () => {
  const grant = { sub: 'u', client_id: 'host', scope: 'joinup:read' };
  expect(validateGrant(grant, ['host'])).toEqual({ id: 'u', write: false });
  expect(() => validateGrant(grant, ['other'])).toThrow();
  expect(extractScopes({ scp: ['joinup:read', 'joinup:write'] })).toEqual(['joinup:read', 'joinup:write']);
  expect(validateGrant({ sub: 'u', client_id: 'dyn', scp: ['joinup:read', 'joinup:write'] })).toEqual({
    id: 'u',
    write: true,
  });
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
test('OAuth subject is the actor and read-only grants cannot mutate', async () => {
  const { jwtVerify } = require('jose');
  const { clerkClient, mapAuthenticatedUser } = require('../utils/auth');
  jwtVerify.mockResolvedValue({
    protectedHeader: { typ: 'at+jwt' },
    payload: { sub: 'account', client_id: 'host', scope: 'joinup:read' },
  });
  clerkClient.users.getUser.mockResolvedValue({ id: 'account' });
  mapAuthenticatedUser.mockImplementation((id) => ({ id, isBanned: false }));
  const invoke = jest.spyOn(actions, 'invoke').mockResolvedValue({ groups: [] });
  try {
    const res = await rpc('tools/call', { name: 'list_groups', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(200);
    expect(res.body.result.structuredContent).toEqual({ groups: [] });
    expect(invoke).toHaveBeenCalledWith('list_groups', {}, expect.objectContaining({ id: 'account' }), null);
    await rpc('tools/call', { name: 'add_players', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(403);
    expect(invoke).toHaveBeenCalledTimes(1);
    mapAuthenticatedUser.mockReturnValue({ id: 'account', isBanned: true });
    await rpc('tools/call', { name: 'find_games', arguments: {} })
      .set('Authorization', 'Bearer fixture')
      .expect(403);
  } finally {
    invoke.mockRestore();
    jwtVerify.mockReset();
  }
});
test('Clerk OAuth compatibility: scp array, application/at+jwt, DCR without static client IDs, rejects session JWTs', async () => {
  const { jwtVerify } = require('jose');
  const { clerkClient, mapAuthenticatedUser } = require('../utils/auth');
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
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      issuer: 'https://clerk.example',
      authorization_endpoint: 'https://clerk.example/oauth/authorize',
      token_endpoint: 'https://clerk.example/oauth/token',
    }),
  });
  const invoke = jest.spyOn(actions, 'invoke').mockResolvedValue({ groups: [] });
  clerkClient.users.getUser.mockResolvedValue({ id: 'user_clerk_1' });
  mapAuthenticatedUser.mockReturnValue({ id: 'user_clerk_1', isBanned: false });
  try {
    const authServerMeta = await request(dcrApp).get('/.well-known/oauth-authorization-server').expect(200);
    expect(authServerMeta.body.authorization_endpoint).toBe('https://clerk.example/oauth/authorize');

    jwtVerify.mockResolvedValueOnce({
      protectedHeader: { typ: 'JWT' },
      payload: { sub: 'user_clerk_1', client_id: 'dyn_123', scp: ['joinup:read'] },
    });
    await dcrRpc('tools/call', { name: 'list_groups', arguments: {} })
      .set('Authorization', 'Bearer session-jwt')
      .expect(401);

    jwtVerify.mockResolvedValueOnce({
      protectedHeader: { typ: 'application/at+jwt' },
      payload: { sub: 'user_clerk_1', client_id: 'dyn_claude_client', scp: ['joinup:read', 'joinup:write'] },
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
