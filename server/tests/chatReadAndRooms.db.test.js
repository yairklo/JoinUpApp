/**
 * Real Postgres. Each member of a group chat has their own unread state, and edit/delete events
 * only ever reach the message's own room, whatever room the client names.
 */
jest.setTimeout(30000);
jest.mock('../utils/auth', () => ({
  authenticateToken: (req, _res, next) => { req.user = { id: req.headers['x-user'], name: 'x' }; next(); },
  attachOptionalUser: (_req, _res, next) => next(),
  invalidateClerkUser: jest.fn(),
  invalidateAccountState: jest.fn(),
  clerkClient: {},
  getClerkUserCached: jest.fn(async () => ({ privateMetadata: {} })),
  isAccountDeleted: jest.fn(async () => false),
}));

const request = require('supertest');
const { prisma } = require('../lib/prisma');
const { app, io } = require('../index');
const { getCounters, getCountersForUsers, markRoomRead } = require('../services/counterService');

const tag = `rr_${Date.now()}`;
const [A, B, C] = ['a', 'b', 'c'].map((x) => `${tag}_${x}`);
const ROOM = `${tag}_room`;
const DM = `${tag}_dm`;
const at = (seconds) => new Date(Date.now() - 60_000 + seconds * 1000);

function connectSync(userId) {
  const handlers = {};
  const socket = {
    id: `s_${userId}`, userId, data: {}, rooms: new Set(), handshake: {},
    join(r) { this.rooms.add(String(r)); }, leave() {}, emit: jest.fn(),
    to: () => ({ emit: jest.fn() }), on(event, fn) { handlers[event] = fn; },
  };
  const ready = io.listeners('connection')[0](socket);
  return { handlers, socket, ready };
}

let events;
let original;
beforeAll(async () => {
  await prisma.user.createMany({ data: [A, B, C].map((id) => ({ id, name: id })) });
  for (const [id, type, users] of [[ROOM, 'GROUP', [A, B, C]], [DM, 'PRIVATE', [A, B]]]) {
    await prisma.chatRoom.create({ data: {
      id, type, participants: { create: users.map((userId) => ({ userId, joinedAt: at(-600) })) },
    } });
  }
});
beforeEach(async () => {
  await prisma.message.deleteMany({ where: { chatRoomId: { in: [ROOM, DM] } } });
  await prisma.userBlock.deleteMany({ where: { blockerId: { in: [A, B, C] } } });
  await prisma.chatParticipant.updateMany({ where: { chatId: { in: [ROOM, DM] } }, data: { lastReadAt: null } });
  await prisma.message.create({ data: { id: `${tag}_m1`, chatRoomId: ROOM, userId: A, text: 'hi', createdAt: at(1) } });
  events = [];
  const adapter = io.of('/').adapter;
  original = adapter.broadcast;
  adapter.broadcast = (packet, opts) => { events.push({ event: packet.data[0], payload: packet.data[1], rooms: [...opts.rooms] }); };
});
afterEach(() => { io.of('/').adapter.broadcast = original; });
afterAll(async () => {
  await prisma.chatRoom.deleteMany({ where: { id: { in: [ROOM, DM] } } });
  await prisma.userBlock.deleteMany({ where: { blockerId: { in: [A, B, C] } } });
  await prisma.user.deleteMany({ where: { id: { in: [A, B, C] } } });
  await prisma.$disconnect();
});

const unread = async (id) => (await getCounters(prisma, id)).unreadMessages;

test('one member reading a group chat leaves it unread for the others', async () => {
  expect([await unread(A), await unread(B), await unread(C)]).toEqual([0, 1, 1]);
  const { handlers, ready } = connectSync(B);
  await ready;
  await handlers.markAsRead({ roomId: ROOM });
  expect([await unread(B), await unread(C)]).toEqual([0, 1]);
});

test('a message after the read position is unread again; moderated and blocked senders never count', async () => {
  await markRoomRead(prisma, B, ROOM);
  await prisma.message.create({ data: { chatRoomId: ROOM, userId: A, text: 'new', createdAt: at(2) } });
  await prisma.message.create({ data: { chatRoomId: ROOM, userId: C, text: 'bad', status: 'blocked', createdAt: at(3) } });
  const chats = await request(app).get(`/api/users/${B}/chats`).set('x-user', B);
  const room = chats.body.find((c) => c.id === ROOM);
  expect(room.unreadCount).toBe(1);
  expect(room.lastMessage.text).toBe('new');
  expect(new Date(room.lastMessage.createdAt).getTime()).toBe((await prisma.message.findFirst({ where: { text: 'new', chatRoomId: ROOM } })).createdAt.getTime());
  await prisma.userBlock.create({ data: { blockerId: B, blockedId: A } });
  expect(await unread(B)).toBe(0);
});

test('chats list names the other side of a private chat', async () => {
  const chats = await request(app).get(`/api/users/${A}/chats`).set('x-user', A);
  expect(chats.body.find((c) => c.id === DM)).toMatchObject({ type: 'private', otherUserId: B, name: B, lastMessage: null, unreadCount: 0 });
});

test('counters for a batch match the single-user result, including friend requests', async () => {
  await prisma.friendRequest.create({ data: { requesterId: A, receiverId: B } });
  const many = await getCountersForUsers(prisma, [A, B, C]);
  expect(many.get(B)).toEqual({ friendRequests: 1, unreadMessages: 1 });
  expect(many.get(C)).toEqual({ friendRequests: 0, unreadMessages: 1 });
  await prisma.userBlock.create({ data: { blockerId: A, blockedId: B } });
  expect((await getCounters(prisma, B)).friendRequests).toBe(0);
  await prisma.friendRequest.deleteMany({ where: { receiverId: B } });
});

test.each([[undefined], ['someone_elses_room']])('edit and delete go to the own room only (client room: %s)', async (roomId) => {
  const { handlers, ready } = connectSync(A);
  await ready;
  events.length = 0;
  await handlers.editMessage({ messageId: `${tag}_m1`, text: 'edited', roomId });
  await handlers.deleteMessage({ messageId: `${tag}_m1`, roomId });
  const sent = events.filter((e) => ['messageUpdated', 'messageDeleted'].includes(e.event));
  expect(sent.map((e) => [e.event, e.rooms, e.payload.roomId])).toEqual([
    ['messageUpdated', [ROOM], ROOM],
    ['messageDeleted', [ROOM], ROOM],
  ]);
});

test('handlers exist before the connection awaits the database', async () => {
  const { handlers, socket, ready } = connectSync(A);
  expect(Object.keys(handlers)).toEqual(expect.arrayContaining(['joinRoom', 'markAsRead', 'message', 'disconnect']));
  expect(socket.rooms.has(`user_${A}`)).toBe(true);
  await ready;
});

test('an oversized or non-string reaction is ignored', async () => {
  const { handlers, ready } = connectSync(B);
  await ready;
  await handlers.addReaction({ messageId: `${tag}_m1`, emoji: 'x'.repeat(5000) });
  await handlers.addReaction({ messageId: `${tag}_m1`, emoji: { a: 1 } });
  expect(await prisma.reaction.count({ where: { messageId: `${tag}_m1` } })).toBe(0);
  await handlers.addReaction({ messageId: `${tag}_m1`, emoji: '👍🏽' });
  expect(await prisma.reaction.count({ where: { messageId: `${tag}_m1` } })).toBe(1);
});

describe('typing shows the stored name only', () => {
  const typed = async (userId, before) => {
    const relayed = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const real = prisma.user.findUnique;
    const spy = jest.spyOn(prisma.user, 'findUnique').mockImplementation(async (args) => {
      await gate;
      return before === 'fail' ? Promise.reject(new Error('db down')) : real.call(prisma.user, args);
    });
    try {
      const { handlers, socket, ready } = connectSync(userId);
      socket.to = () => ({ emit: (event, payload) => relayed.push([event, payload.userName]) });
      const typing = handlers.typing({ roomId: ROOM, isTyping: true, userName: 'The Organizer' });
      await new Promise((r) => setTimeout(r, 50));
      expect(relayed).toEqual([]); // nothing goes out under an unverified name
      release();
      await Promise.all([typing, ready]);
      return relayed;
    } finally {
      spy.mockRestore();
    }
  };
  test('typing before the profile has loaded waits for it', async () => {
    expect(await typed(A)).toEqual([['typing', A], ['typing:start', A]]);
  });
  test('a name that was missing at connect is picked up later in the same connection', async () => {
    const relayed = [];
    const spy = jest.spyOn(prisma.user, 'findUnique').mockResolvedValueOnce(null);
    try {
      const { handlers, socket, ready } = connectSync(A);
      await ready;
      socket.to = () => ({ emit: (event, payload) => relayed.push(payload.userName) });
      await handlers.typing({ roomId: ROOM, isTyping: true, userName: 'The Organizer' });
    } finally {
      spy.mockRestore();
    }
    expect(relayed).toEqual([A, A]);
  });
  test('without a readable profile the name is neutral, not the client\'s', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await typed(A, 'fail')).toEqual([['typing', 'משתמש'], ['typing:start', 'משתמש']]);
  });
});
