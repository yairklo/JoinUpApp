/** Real Postgres: people suggestions, message paging, API headers and Israel-date lists. */
jest.setTimeout(30000);
jest.mock('../utils/auth', () => {
  const user = (req) => ({ id: req.headers['x-user'], name: 'x' });
  return {
    authenticateToken: (req, _res, next) => { req.user = user(req); next(); },
    attachOptionalUser: (req, _res, next) => { if (req.headers['x-user']) req.user = user(req); next(); },
    invalidateClerkUser: jest.fn(),
    invalidateAccountState: jest.fn(),
    clerkClient: {},
    getClerkUserCached: jest.fn(async () => ({})),
    isAccountDeleted: jest.fn(async () => false),
  };
});

const request = require('supertest');
const { prisma } = require('../lib/prisma');
const { app } = require('../index');
const { cleanupOldReceipts } = require('../workers/cleanupWorker');

const tag = `ah_${Date.now()}`;
const id = (x) => `${tag}_${x}`;
const born = (years) => new Date(Date.now() - (years * 365.25 + 30) * 86400000);
const people = { unknownAge: null, me: 30, friend: 30, fof: 30, fofMinor: 15, teammate: 30, stranger: 30, blocked: 30, asked: 30, minorMe: 15 };
const befriend = (a, b) => {
  const [userAId, userBId] = [id(a), id(b)].sort();
  return prisma.friendship.create({ data: { userAId, userBId } });
};
const suggested = async (viewer) => {
  const res = await request(app).get('/api/users?take=50').set('x-user', id(viewer));
  expect(res.status).toBe(200);
  return res.body.map((u) => u.id.replace(`${tag}_`, ''));
};

beforeAll(async () => {
  await prisma.user.createMany({
    data: Object.entries(people).map(([k, age]) => ({ id: id(k), name: k, city: 'חיפה', birthDate: age === null ? null : born(age) })),
  });
  await befriend('me', 'friend');
  for (const other of ['unknownAge', 'fof', 'fofMinor', 'blocked', 'asked', 'minorMe']) await befriend('friend', other);
  await prisma.userBlock.create({ data: { blockerId: id('blocked'), blockedId: id('me') } });
  await prisma.friendRequest.create({ data: { requesterId: id('me'), receiverId: id('asked') } });
  await prisma.field.create({ data: { id: id('field'), name: 'מגרש', location: 'x', type: 'OPEN', city: 'חיפה' } });
  await prisma.game.create({ data: {
    id: id('game'), fieldId: id('field'), start: new Date(Date.now() - 86400000), maxPlayers: 10, organizerId: id('me'),
    participants: { create: [{ userId: id('me') }, { userId: id('teammate') }, { userId: id('stranger'), status: 'PENDING' }] },
  } });
  await prisma.chatRoom.create({ data: { id: id('room'), type: 'GROUP', participants: { create: [{ userId: id('me') }] } } });
  const same = new Date();
  await prisma.message.createMany({
    data: Array.from({ length: 7 }, (_, i) => ({
      id: id(`m${i}`), chatRoomId: id('room'), userId: id('friend'), text: String(i),
      // m2..m4 share a timestamp: paging must not skip or repeat them.
      createdAt: new Date(same.getTime() + (i >= 2 && i <= 4 ? 2 : i) * 1000),
    })),
  });
});

afterAll(async () => {
  const like = { startsWith: tag };
  await prisma.chatRoom.deleteMany({ where: { id: like } });
  await prisma.participation.deleteMany({ where: { gameId: like } });
  await prisma.game.deleteMany({ where: { id: like } });
  await prisma.field.deleteMany({ where: { id: like } });
  await prisma.friendship.deleteMany({ where: { userAId: like } });
  await prisma.friendRequest.deleteMany({ where: { requesterId: like } });
  await prisma.userBlock.deleteMany({ where: { blockerId: like } });
  await prisma.userSport.deleteMany({ where: { userId: like } });
  await prisma.user.deleteMany({ where: { id: like } });
  await prisma.$disconnect();
});

test('suggestions are connections only: no strangers, minors, friends, blocked or pending people', async () => {
  expect((await suggested('me')).sort()).toEqual(['fof', 'teammate']);
});

test('a minor is only shown other minors, and nobody unconnected is shown anyone', async () => {
  expect(await suggested('minorMe')).toEqual(['fofMinor']);
  expect(await suggested('stranger')).toEqual([]);
});

test('suggestions carry no city or birth date', async () => {
  const res = await request(app).get('/api/users').set('x-user', id('minorMe'));
  expect(res.body[0].city).toBeNull();
  expect(res.body[0]).not.toHaveProperty('birthDate');
});

test('`before` pages back through the whole room without gaps or repeats', async () => {
  const seen = [];
  let before;
  for (let i = 0; i < 10; i++) {
    const res = await request(app).get('/api/messages').query({ roomId: id('room'), limit: 2, ...(before ? { before } : {}) }).set('x-user', id('me'));
    expect(res.status).toBe(200);
    if (!res.body.length) break;
    seen.unshift(...res.body.map((m) => m.text));
    before = res.body[0].id;
  }
  expect(seen).toEqual(['0', '1', '2', '3', '4', '5', '6']);
  const foreign = await request(app).get('/api/messages').query({ roomId: id('room'), before: 'nope' }).set('x-user', id('me'));
  expect(foreign.status).toBe(400);
});

test('API responses carry the baseline security headers', async () => {
  const res = await request(app).get('/api/health');
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['x-powered-by']).toBeUndefined();
});

// CI runs in UTC and developers mostly in Israel, so the expected instants are absolute.
test.each([
  ['after midnight in Israel, still yesterday in UTC', '2026-07-10T22:30:00Z', '2026-07-10T22:00:00.000Z', '2026-07-11T21:00:00.000Z'],
  ['just after midnight: yesterday does not leak in', '2026-07-10T21:10:00Z', '2026-07-10T21:00:00.000Z', '2026-07-11T21:00:00.000Z'],
  ['afternoon in winter', '2026-12-29T12:00:00Z', '2026-12-29T11:30:00.000Z', '2026-12-29T22:00:00.000Z'],
  ['the 25-hour day when summer time ends', '2026-10-25T10:00:00Z', '2026-10-25T09:30:00.000Z', '2026-10-25T22:00:00.000Z'],
])('"today" is the Israeli day in any process timezone: %s', async (_name, now, gte, lt) => {
  const { getTodayCityGames } = require('../services/gameService');
  const spy = jest.spyOn(prisma.game, 'findMany').mockResolvedValue([]);
  jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
  try {
    await getTodayCityGames('', null);
    const where = JSON.stringify(spy.mock.calls[0][0].where);
    expect(where).toContain(JSON.stringify({ start: { gte, lt } }).slice(1, -1));
  } finally {
    jest.useRealTimers();
    spy.mockRestore();
  }
});

test('idempotency receipts are dropped after the retention window', async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await prisma.rosterReceipt.createMany({ data: [
    { key: id('old'), digest: 'd', createdAt: new Date(Date.now() - 8 * 86400000) },
    { key: id('new'), digest: 'd' },
  ] });
  await cleanupOldReceipts();
  expect((await prisma.rosterReceipt.findMany({ where: { key: { startsWith: tag } } })).map((r) => r.key)).toEqual([id('new')]);
  await prisma.rosterReceipt.deleteMany({ where: { key: { startsWith: tag } } });
});

test('a profile update with an unknown sport keeps the current sports; oversized text is refused', async () => {
  await request(app).get('/api/users/sports');
  const sport = await prisma.sport.findFirst();
  const put = (body) => request(app).put(`/api/users/${id('me')}`).set('x-user', id('me')).send(body);
  expect((await put({ sportsData: [{ sportId: sport.id }] })).status).toBe(200);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  expect((await put({ sportsData: [{ sportId: 'missing' }] })).status).toBe(500);
  expect(await prisma.userSport.count({ where: { userId: id('me') } })).toBe(1);
  expect((await put({ city: 'x'.repeat(500) })).status).toBe(400);
});

test('ranked search ranks every candidate; only plain lists are cut to the page ceiling', async () => {
  const { searchGames } = require('../services/gameService');
  const spy = jest.spyOn(prisma.game, 'findMany').mockResolvedValue([]);
  try {
    await searchGames({ lat: 32, lng: 34 }, undefined, { ranked: true });
    await searchGames({}, undefined, {});
    expect(spy.mock.calls.map(([args]) => args.take)).toEqual([undefined, 500]);
  } finally {
    spy.mockRestore();
  }
});

test('the nearest game wins although more than 500 games start before it', async () => {
  const { searchGames } = require('../services/gameService');
  const near = id('near');
  const far = id('far');
  const day = Date.UTC(2033, 0, 10);
  const field = { location: 'x', type: 'OPEN', city: 'x' };
  await prisma.field.createMany({ data: [{ ...field, id: near, name: 'near', lat: 29.55, lng: 34.95 }, { ...field, id: far, name: 'far', lat: 33.2, lng: 35.6 }] });
  await prisma.game.createMany({ data: [
    ...Array.from({ length: 510 }, (_, i) => ({ id: id(`far${i}`), fieldId: far, start: new Date(day + i * 1000), maxPlayers: 10, organizerId: id('me') })),
    { id: id('nearest'), fieldId: near, start: new Date(day + 20 * 3600000), maxPlayers: 10, organizerId: id('me') },
  ] });
  const [first] = await searchGames({ date: '2033-01-10', lat: 29.55, lng: 34.95, limit: 1 }, undefined, { ranked: true });
  expect(first.id).toBe(id('nearest'));
});

test('a minor still gets suggestions when many adults are connected more strongly', async () => {
  const adults = Array.from({ length: 12 }, (_, i) => id(`crowd${i}`));
  await prisma.user.createMany({ data: adults.map((userId) => ({ id: userId, name: userId, birthDate: born(40) })) });
  await prisma.game.create({ data: {
    id: id('crowdgame'), fieldId: id('field'), start: new Date(Date.now() - 86400000), maxPlayers: 20, organizerId: id('me'),
    participants: { create: [id('minorMe'), ...adults].map((userId) => ({ userId })) },
  } });
  await prisma.friendship.createMany({ data: adults.map((a) => { const [userAId, userBId] = [a, id('friend')].sort(); return { userAId, userBId }; }) });
  const res = await request(app).get('/api/users?take=1').set('x-user', id('minorMe'));
  expect(res.body.map((u) => u.id)).toEqual([id('fofMinor')]);
});

describe('city announcement ceiling', () => {
  const service = () => require('../services/gameService');
  const CITY = `${tag}_city`;
  const field = { name: 'f', city: CITY, location: 'x' };
  const announce = async (organizerId, gameId) => {
    const send = jest.spyOn(service().notificationService, 'sendNotificationToMany').mockResolvedValue({});
    try {
      await service().notifyNetworkOfNewGame({ id: gameId, sport: 'SOCCER', start: new Date(), isFriendsOnly: false, organizerId, field }, { id: organizerId, name: 'o' }, null);
      return send.mock.calls.some(([, type]) => type === 'NEW_GAME_IN_CITY');
    } finally { send.mockRestore(); }
  };
  const games = (organizerId, prefix, count, extra = {}) => prisma.game.createMany({ data: Array.from({ length: count }, (_, i) => ({
    id: id(`${prefix}${i}`), fieldId: id('field'), organizerId, maxPlayers: 10, start: new Date(Date.now() + (i + 1) * 86400000), ...extra,
  })) });
  const organizer = async (k) => { await prisma.user.create({ data: { id: id(k), name: k } }); return id(k); };
  beforeAll(() => prisma.user.create({ data: { id: id('listener'), name: 'l', city: CITY } }));
  afterAll(() => prisma.gameSeries.deleteMany({ where: { id: { startsWith: tag } } }).catch(() => {}));

  test('one group with many dates is one announcement', async () => {
    const o = await organizer('groupOrg');
    await prisma.gameSeries.create({ data: { id: id('series'), organizerId: o, type: 'CUSTOM', fieldName: 'f', fieldLocation: 'x', duration: 1, time: '20:00', maxPlayers: 10 } });
    await games(o, 'sg', 15, { seriesId: id('series') });
    await games(o, 'private', 15, { isFriendsOnly: true });
    expect(await announce(o, id('sg0'))).toBe(true);
  });

  test('the eleventh separate public game in a day is not announced', async () => {
    const o = await organizer('busyOrg');
    await games(o, 'b', 10);
    expect(await announce(o, id('b9'))).toBe(true);
    await games(o, 'c', 1);
    expect(await announce(o, id('c0'))).toBe(false);
  });
});
