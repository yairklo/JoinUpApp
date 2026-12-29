/**
 * Hermetic (prisma + auth mocked, no DB): guest seat names appear for managers and confirmed
 * players, everyone else gets a generic label, and no roster query loads the claim-token hash.
 */
const express = require('express');
const request = require('supertest');

const mockPrisma = {
  game: { findUnique: jest.fn(), findFirst: jest.fn() },
  gameRole: { findFirst: jest.fn(async () => null) },
  participation: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(async () => ({})) },
  user: { findMany: jest.fn(async () => []) },
  chatRoom: { findUnique: jest.fn(async () => ({ id: 'g1' })) },
  fieldPhoto: { findMany: jest.fn(async () => []) },
};
jest.mock('../lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('../utils/fieldPhotos', () => ({
  ...jest.requireActual('../utils/fieldPhotos'),
  stripHiddenPhotoUrlsFromEmbeddedFields: async (_prisma, value) => value,
}));
jest.mock('../utils/auth', () => ({
  authenticateToken: (req, _res, next) => { req.user = { id: req.headers['x-test-user'] }; next(); },
  attachOptionalUser: (_req, _res, next) => next(),
}));

const { mapGameForClient, getGameById, broadcastGameUpdate } = require('../services/gameService');
const { mapGameForClient: mapSeriesGame } = require('../routes/series');
const { buildPickSessionState, computeBench } = require('../services/pickSessionService');
const { guestNameInclude } = require('../utils/participantIdentity');

const LABEL = 'אורח';
const KEY = 'guest:seat1';
const player = (userId, status = 'CONFIRMED') => ({
  id: 'p-' + userId, userId, status, user: { id: userId, name: 'Name ' + userId, imageUrl: null },
});
const seat = (id, name, extra = {}) => ({ id, userId: null, user: null, status: 'CONFIRMED', guest: { name }, ...extra });
const makeGame = (over = {}) => ({
  id: 'g1',
  start: new Date(Date.now() + 86400000),
  duration: 1,
  maxPlayers: 10,
  organizerId: 'org',
  status: 'OPEN',
  field: { name: 'F', location: 'L', city: 'C' },
  roles: [
    { userId: 'org', role: 'ORGANIZER' },
    { userId: 'exOrg', role: 'ORGANIZER' },
    { userId: 'mod', role: 'MODERATOR' },
    { userId: 'mgr', role: 'MANAGER', user: { name: 'Mgr' } },
  ],
  teams: [{ id: 't1', name: 'A', color: '#fff' }],
  participants: [
    player('org'), player('plays'), player('waits', 'WAITLISTED'), player('asked', 'PENDING'),
    seat('seat1', 'Alex'), seat('seat2', 'Dana', { teamId: 't1' }), seat('seat3', 'Noa', { status: 'WAITLISTED' }),
  ],
  ...over,
});

const INSIDERS = ['org', 'mgr', 'plays'];
const OUTSIDERS = ['stranger', 'waits', 'asked', 'exOrg', 'mod', undefined];
const names = (dto) => [...dto.participants, ...dto.waitlistParticipants]
  .filter((p) => p.id.startsWith('guest:')).map((p) => p.name);

describe.each([['gameService', mapGameForClient], ['series', mapSeriesGame]])('%s mapper', (_n, map) => {
  test.each(INSIDERS)('%s sees guest names', (viewer) => {
    expect(names(map(makeGame(), viewer))).toEqual(['Alex', 'Dana', 'Noa']);
  });

  test.each(OUTSIDERS)('%s gets the generic label', (viewer) => {
    const dto = map(makeGame(), viewer);
    expect(names(dto)).toEqual([LABEL, LABEL, LABEL]);
    expect(JSON.stringify(dto)).not.toMatch(/Alex|Dana|Noa/);
  });

  test('ids and account names are unchanged', () => {
    const dto = map(makeGame(), 'stranger');
    expect(dto.participants.map((p) => p.id)).toEqual(['org', 'plays', KEY, 'guest:seat2']);
    expect(dto.participants[1].name).toBe('Name plays');
  });
});

test('a query that forgot the guest relation still never yields a blank name', () => {
  const game = makeGame({ participants: [{ id: 'seat1', userId: null, status: 'CONFIRMED' }] });
  expect(mapGameForClient(game, 'org').participants[0].name).toBe(LABEL);
});

test('signed-out game page gets the label', async () => {
  mockPrisma.game.findUnique.mockResolvedValue(makeGame());
  const view = await getGameById('g1', undefined);
  expect(view.participants.find((p) => p.id === KEY).name).toBe(LABEL);
  expect(JSON.stringify(view)).not.toMatch(/Alex|Dana|Noa/);
});

test('a live update is mapped per recipient', async () => {
  mockPrisma.game.findUnique.mockResolvedValue(makeGame());
  const sent = {};
  const io = { to: (room) => ({ emit: (_e, dto) => { sent[room] = names(dto); } }) };
  await broadcastGameUpdate(io, 'g1');
  expect(sent.user_plays).toEqual(['Alex', 'Dana', 'Noa']);
  expect(sent.user_mgr).toEqual(['Alex', 'Dana', 'Noa']);
  expect(sent.user_waits).toEqual([LABEL, LABEL, LABEL]);
  expect(sent.user_asked).toEqual([LABEL, LABEL, LABEL]);
  expect(mockPrisma.game.findUnique.mock.calls.at(-1)[0].include.participants.include.guest).toEqual(guestNameInclude);
});

describe('pick session', () => {
  test('bench and teams carry guest names for a manager', async () => {
    mockPrisma.game.findUnique.mockResolvedValue(makeGame());
    const state = await buildPickSessionState('g1', 'mgr');
    expect(state.bench.find((p) => p.id === KEY).name).toBe('Alex');
    expect(state.teams[0].players).toEqual([{ id: 'guest:seat2', name: 'Dana', avatar: null }]);
    expect(mockPrisma.game.findUnique.mock.calls.at(-1)[0].include.participants.include.guest).toEqual(guestNameInclude);
  });

  test('computeBench hides names unless told otherwise', () => {
    expect(computeBench([seat('seat1', 'Alex')], [])).toEqual([{ id: KEY, name: LABEL, avatar: null }]);
  });
});

test('join requests name a waitlisted guest for the manager and stay closed to players', async () => {
  const app = express();
  app.use('/api/games', require('../routes/gameRoster'));
  mockPrisma.game.findUnique.mockResolvedValue({ organizerId: 'org' });
  mockPrisma.participation.findMany.mockImplementation(async ({ where }) => (
    where.status === 'REJECTED' ? [] : [seat('seat3', 'Noa', { status: 'WAITLISTED', createdAt: new Date() })]));

  const ok = await request(app).get('/api/games/g1/join-requests').set('x-test-user', 'org');
  expect(ok.status).toBe(200);
  expect(ok.body.waitlist[0].name).toBe('Noa');
  for (const [args] of mockPrisma.participation.findMany.mock.calls) expect(args.include.guest).toEqual(guestNameInclude);

  const denied = await request(app).get('/api/games/g1/join-requests').set('x-test-user', 'plays');
  expect(denied.status).toBe(403);
});

test('a roster change answers a non-playing manager with guest names', async () => {
  const app = express();
  app.use('/api/games', require('../routes/gameRoster'));
  // Honour `include`, so dropping `guest` or `roles` from the reload query fails here.
  mockPrisma.game.findUnique.mockImplementation(async ({ include = {} }) => {
    const game = makeGame();
    if (!include.roles) delete game.roles;
    if (!include.participants?.include?.guest) game.participants.forEach((p) => { delete p.guest; });
    return game;
  });
  mockPrisma.gameRole.findFirst.mockResolvedValueOnce({ role: 'MANAGER' });
  mockPrisma.participation.findFirst.mockResolvedValue(player('asked', 'PENDING'));

  const res = await request(app).post('/api/games/g1/join-requests/asked/reject').set('x-test-user', 'mgr');
  expect(res.status).toBe(200);
  expect(names(res.body)).toEqual(['Alex', 'Dana', 'Noa']);
});

test('roster queries load the guest name only, never the claim-token hash', () => {
  expect(guestNameInclude).toEqual({ select: { name: true } });
});
