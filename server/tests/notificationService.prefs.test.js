// Unit test of the delivery gate in NotificationService with a fake prisma — no DB.
jest.mock('firebase-admin', () => ({ apps: [], initializeApp: jest.fn(), credential: { cert: jest.fn() }, messaging: jest.fn() }));

const { NotificationService } = require('../services/notificationService');

function makePrisma({ settings = [], mutes = [], userName = undefined } = {}) {
  let n = 0;
  return {
    userNotificationSettings: { findMany: jest.fn(async ({ where }) => settings.filter(s => where.userId.in.includes(s.userId))) },
    notificationMute: { findMany: jest.fn(async ({ where }) => mutes.filter(m => where.userId.in.includes(m.userId) && where.targetId.in.includes(m.targetId))) },
    notification: { create: jest.fn(async ({ data }) => ({ id: `n${++n}`, createdAt: new Date(), ...data })) },
    userDevice: { findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => (userName === undefined ? null : { name: userName })) },
  };
}

function makeIo() {
  const emit = jest.fn();
  return { emit, io: { to: jest.fn(() => ({ emit })) } };
}

describe('NotificationService preference gate', () => {
  const NOT_QUIET = { quietHoursEnabled: false };

  test('in-app off: no row and no socket event, push still sent', async () => {
    const prisma = makePrisma({ settings: [{ userId: 'u1', ...NOT_QUIET, friendGamesInApp: false }] });
    const svc = new NotificationService(prisma);
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    const { io, emit } = makeIo();
    const result = await svc.sendNotification('u1', 'FRIEND_NEW_GAME', 't', 'b', { gameId: 'g1', actorId: 'a1' }, io);
    expect(result).toBeNull();
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(1);
  });

  test('push off: row + socket but no push', async () => {
    const prisma = makePrisma({ settings: [{ userId: 'u1', invitationsPush: false }] });
    const svc = new NotificationService(prisma);
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    const { io, emit } = makeIo();
    const row = await svc.sendNotification('u1', 'GAME_INVITATION', 't', 'b', { gameId: 'g1' }, io);
    expect(row.id).toBe('n1');
    expect(emit).toHaveBeenCalledWith('notification', expect.objectContaining({ id: 'n1' }));
    expect(push).not.toHaveBeenCalled();
  });

  test('default city game: in-app only', async () => {
    const svc = new NotificationService(makePrisma());
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    const row = await svc.sendNotification('u1', 'NEW_GAME_IN_CITY', 't', 'b', { gameId: 'g1' });
    expect(row).not.toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  test('muted actor suppresses FRIEND_NEW_GAME but not GAME_CANCELLED', async () => {
    const prisma = makePrisma({ mutes: [{ userId: 'u1', targetType: 'USER', targetId: 'a1', until: null }] });
    const svc = new NotificationService(prisma);
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    expect(await svc.sendNotification('u1', 'FRIEND_NEW_GAME', 't', 'b', { gameId: 'g1', actorId: 'a1' })).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(await svc.sendNotification('u1', 'GAME_CANCELLED', 't', 'b', { gameId: 'g1', actorId: 'a1' })).not.toBeNull();
    expect(push).toHaveBeenCalledTimes(1);
  });

  test('sendPushOnly respects messages switch', async () => {
    const prisma = makePrisma({ settings: [{ userId: 'u1', messagesEnabled: false }] });
    const svc = new NotificationService(prisma);
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    await svc.sendPushOnly('u1', 'NEW_MESSAGE', 't', 'b', { chatId: 'c1' });
    expect(push).not.toHaveBeenCalled();
  });

  test('sendNotificationToMany loads preferences once for the whole batch and isolates failures', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `u${i}`);
    const prisma = makePrisma({ settings: [{ userId: 'u3', cityGamesInApp: false }] });
    prisma.notification.create.mockImplementation(async ({ data }) => {
      if (data.userId === 'u7') throw new Error('boom');
      return { id: `n_${data.userId}`, createdAt: new Date(), ...data };
    });
    const svc = new NotificationService(prisma);
    jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    const stats = await svc.sendNotificationToMany([...ids, 'u1'], 'NEW_GAME_IN_CITY', 't', 'b', { gameId: 'g1', actorId: 'a1' });
    expect(prisma.userNotificationSettings.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.notificationMute.findMany).toHaveBeenCalledTimes(1);
    expect(stats.skipped).toBe(1); // u3
    expect(stats.failed).toBe(1); // u7
    expect(stats.stored).toBe(118); // 121 recipients - u3 skipped - u7 failed
    expect(prisma.notification.create).toHaveBeenCalledTimes(119); // includes u7's failed attempt
  });
});

describe('batched push', () => {
  test('sendPushOnlyToMany: one preferences query, one device query, opted-out users skipped', async () => {
    const prisma = makePrisma({ settings: [{ userId: 'u2', messagesEnabled: false }] });
    prisma.userDevice.findMany.mockImplementation(async ({ where }) => where.userId.in.map((userId) => ({ userId, fcmToken: `tok_${userId}` })));
    const svc = new NotificationService(prisma);
    const fcm = jest.spyOn(svc, 'sendFirebasePush').mockResolvedValue();
    await svc.sendPushOnlyToMany(['u1', 'u2', 'u3', 'u1'], 'NEW_MESSAGE', 't', 'b', { chatId: 'c1' });
    expect(prisma.userNotificationSettings.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.userDevice.findMany).toHaveBeenCalledTimes(1);
    expect(fcm.mock.calls[0][0].map((d) => d.userId)).toEqual(['u1', 'u3']);
  });

  test('a fan-out gives each device its own notificationId', async () => {
    const prisma = makePrisma();
    prisma.userDevice.findMany.mockImplementation(async ({ where }) => where.userId.in.map((userId) => ({ userId, fcmToken: `tok_${userId}` })));
    prisma.notification.create.mockImplementation(async ({ data }) => ({ id: `n_${data.userId}`, createdAt: new Date() }));
    const svc = new NotificationService(prisma);
    const fcm = jest.spyOn(svc, 'sendFirebasePush').mockResolvedValue();
    await svc.sendNotificationToMany(['u1', 'u2'], 'GAME_CANCELLED', 't', 'b', { gameId: 'g1' });
    const [devices, , , , dataFor] = fcm.mock.calls[0];
    expect(devices.map((d) => dataFor(d).notificationId)).toEqual(['n_u1', 'n_u2']);
  });

  test('removeDevice only deletes the caller\'s own row', async () => {
    const prisma = makePrisma();
    prisma.userDevice.deleteMany = jest.fn(async () => ({ count: 0 }));
    await new NotificationService(prisma).removeDevice('u1', { fcmToken: 'tok' });
    expect(prisma.userDevice.deleteMany).toHaveBeenCalledWith({ where: { fcmToken: 'tok', userId: 'u1' } });
  });
});

describe('NotificationService identity redaction', () => {
  test('in-app row, socket payload, and push use the display name instead of an email', async () => {
    const prisma = makePrisma({ userName: 'נועה' });
    const svc = new NotificationService(prisma);
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    const { io, emit } = makeIo();
    const row = await svc.sendNotification(
      'org',
      'GAME_JOIN_REQUEST',
      'מישהו הצטרף למשחק שלך',
      'qa.minor.20oct@mailinator.com הצטרף/ה למשחק שלך',
      { gameId: 'g1', actorId: 'minor1', link: '/game/g1', titleEn: 'qa.minor.20oct@mailinator.com joined' },
      io,
    );
    expect(row.body).toBe('נועה הצטרף/ה למשחק שלך');
    expect(row.data.titleEn).toBe('נועה joined');
    expect(JSON.stringify(row)).not.toMatch(/@/);
    expect(emit).toHaveBeenCalledWith('notification', expect.objectContaining({
      body: 'נועה הצטרף/ה למשחק שלך',
    }));
    expect(push).toHaveBeenCalledWith(
      'org',
      'GAME_JOIN_REQUEST',
      'מישהו הצטרף למשחק שלך',
      'נועה הצטרף/ה למשחק שלך',
      expect.objectContaining({ titleEn: 'נועה joined' }),
    );
  });

  test('request copy falls back to משתמש when no public name exists', async () => {
    const prisma = makePrisma({ userName: 'qa.minor.20oct@mailinator.com' });
    const svc = new NotificationService(prisma);
    jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    const row = await svc.sendNotification(
      'org',
      'GAME_JOIN_REQUEST',
      'בקשת הצטרפות חדשה',
      'qa.minor.20oct@mailinator.com ביקש/ה להצטרף למשחק שלך וממתין/ה לאישורך',
      { gameId: 'g1', actorId: 'minor1' },
    );
    expect(row.body).toBe('משתמש ביקש/ה להצטרף למשחק שלך וממתין/ה לאישורך');
    expect(JSON.stringify(row)).not.toMatch(/@/);
  });

  test('chat push title does not keep an email sender name', async () => {
    const prisma = makePrisma({ userName: 'דני' });
    const svc = new NotificationService(prisma);
    const push = jest.spyOn(svc, 'sendPushToAllDevices').mockResolvedValue();
    await svc.sendPushOnly('u1', 'NEW_MESSAGE', 'qa.minor.20oct@mailinator.com', 'בוא נשחק', {
      chatId: 'c1', actorId: 'minor1', senderId: 'minor1',
    });
    expect(push).toHaveBeenCalledWith(
      'u1', 'NEW_MESSAGE', 'דני', 'בוא נשחק',
      expect.objectContaining({ senderId: 'minor1' }),
    );
  });
});
