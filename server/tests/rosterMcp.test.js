const request = require('supertest');
const express = require('express');
jest.mock('../lib/prisma', () => ({ prisma: {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../utils/auth', () => ({
  clerkClient: { users: { getUser: jest.fn() } },
  mapAuthenticatedUser: jest.fn(),
}));
const { mount, validateGrant } = require('../mcp/mount');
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
    .expect('www-authenticate', /oauth-protected-resource/);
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
  jwtVerify.mockResolvedValue({ payload: { sub: 'account', client_id: 'host', scope: 'joinup:read' } });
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
