const { randomUUID } = require('node:crypto');

jest.mock('../lib/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
    },
    friendship: { findMany: jest.fn() },
    playerGroup: { deleteMany: jest.fn() },
    rosterReceipt: { create: jest.fn(), findUnique: jest.fn() },
  },
}));

const { prisma } = require('../lib/prisma');
const { isAgeGateAllowed } = require('../utils/ageGatePolicy');
const { LEGAL_VERSION } = require('../shared/ageGate');
const roster = require('../services/roster');
const actions = require('../services/rosterActions');
const gameActions = require('../services/gameActions');

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.AGE_GATE_ENFORCED;
});

describe('P0-3: age gate policy & unsynced Clerk user sync', () => {
  test('isAgeGateAllowed aligns with AGE_GATE_ENFORCED while always blocking known underage/unconsented minors', () => {
    const under13 = { birthDate: new Date(Date.now() - 10 * 365.25 * 86400000) };
    const unconsentedMinorNoTerms = { birthDate: new Date(Date.now() - 15 * 365.25 * 86400000) };
    const consentedMinorNoTerms = {
      birthDate: new Date(Date.now() - 15 * 365.25 * 86400000),
      guardianConsentAt: new Date(),
    };
    const preAgeGateUser = { birthDate: null, termsAcceptedAt: null };
    const okAdult = {
      birthDate: new Date('1990-01-01'),
      termsAcceptedAt: new Date(),
      termsVersion: LEGAL_VERSION,
    };

    // Global enforcement OFF
    expect(isAgeGateAllowed(under13)).toBe(false);
    expect(isAgeGateAllowed(unconsentedMinorNoTerms)).toBe(false);
    expect(isAgeGateAllowed(consentedMinorNoTerms)).toBe(true);
    expect(isAgeGateAllowed(preAgeGateUser)).toBe(true);
    expect(isAgeGateAllowed(okAdult)).toBe(true);

    // Global enforcement ON
    process.env.AGE_GATE_ENFORCED = 'true';
    expect(isAgeGateAllowed(preAgeGateUser)).toBe(false);
    expect(isAgeGateAllowed(consentedMinorNoTerms)).toBe(false);
    expect(isAgeGateAllowed(okAdult)).toBe(true);
  });

  test('rosterActions.invoke upserts missing local User row instead of throwing ACCOUNT_DELETED', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null);
    prisma.user.upsert.mockResolvedValueOnce({
      id: 'user_new',
      name: 'New Player',
      deletedAt: null,
      birthDate: null,
      termsAcceptedAt: null,
      termsVersion: null,
      guardianConsentAt: null,
    });
    prisma.friendship.findMany.mockResolvedValueOnce([]);
    prisma.user.findMany.mockResolvedValueOnce([]);

    const res = await actions.invoke(
      'find_friends',
      {},
      { id: 'user_new', name: 'New Player', email: 'new@example.com' },
      null,
    );
    expect(prisma.user.upsert).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ items: [], nextOffset: null });
  });
});

describe('P1-5: list_claims above ROSTER_LOCKED and claim_options guards', () => {
  function baseGame(overrides = {}) {
    return {
      id: 'g1',
      organizerId: 'org1',
      status: 'OPEN',
      pickSessionStatus: 'IN_PROGRESS',
      lotteryEnabled: true,
      lotteryExecutedAt: null,
      requireClaimApproval: false,
      rosterLink: { tokenHash: roster.hash('tok123'), expiresAt: new Date(Date.now() + 60000) },
      roles: [],
      teams: [],
      participants: [
        { id: 'p_org', userId: 'org1', status: 'CONFIRMED', guest: null, user: { name: 'Org' } },
        { id: 'p_guest', userId: null, status: 'CONFIRMED', guest: { name: 'Guest' }, user: null },
      ],
      ...overrides,
    };
  }

  function makeTx(game, { blocked = false, claims = [] } = {}) {
    return {
      $queryRaw: jest.fn().mockResolvedValue([]),
      game: { findUnique: jest.fn().mockResolvedValue(game) },
      userBlock: { findFirst: jest.fn().mockResolvedValue(blocked ? { id: 'blk' } : null) },
      seatClaim: { findMany: jest.fn().mockResolvedValue(claims) },
    };
  }

  test('list_claims succeeds for manager even when lottery is pending or pick session is active', async () => {
    const tx = makeTx(baseGame(), {
      claims: [{ id: 'c1', seatId: 'p_guest', userId: 'u2', user: { name: 'Claimant' } }],
    });
    const res = await roster.execute(tx, 'list_claims', { gameId: 'g1' }, 'org1', []);
    expect(res).toEqual({
      claims: [{ claimId: 'c1', participantId: 'p_guest', name: 'Claimant', userId: 'u2' }],
    });
  });

  test('list_claims rejects non-managers even above ROSTER_LOCKED', async () => {
    const tx = makeTx(baseGame({ participants: [
      { id: 'p_org', userId: 'org1', status: 'CONFIRMED', guest: null, user: { name: 'Org' } },
      { id: 'p_player', userId: 'u2', status: 'CONFIRMED', guest: null, user: { name: 'Player' } },
    ] }));
    await expect(roster.execute(tx, 'list_claims', { gameId: 'g1' }, 'u2', [])).rejects.toMatchObject({
      reason: 'FORBIDDEN',
    });
  });

  test('claim_options rejects non-OPEN games and blocked users', async () => {
    const closedTx = makeTx(baseGame({ status: 'CANCELLED' }));
    await expect(
      roster.execute(closedTx, 'claim_options', { gameId: 'g1', token: 'tok123' }, 'u2', []),
    ).rejects.toMatchObject({ reason: 'ROSTER_LOCKED' });

    const blockedTx = makeTx(baseGame(), { blocked: true });
    await expect(
      roster.execute(blockedTx, 'claim_options', { gameId: 'g1', token: 'tok123' }, 'u2', []),
    ).rejects.toMatchObject({ reason: 'FORBIDDEN' });

    const openTx = makeTx(baseGame());
    const ok = await roster.execute(openTx, 'claim_options', { gameId: 'g1', token: 'tok123' }, 'u2', []);
    expect(ok.players).toEqual([{ participantId: 'p_guest', name: 'Guest' }]);
  });
});

describe('P1-6: duplicate remove_players IDs and delete_group NOT_FOUND', () => {
  test('remove_players rejects duplicate participantIds before mutating', async () => {
    const del = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      game: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'g1',
          organizerId: 'org1',
          status: 'OPEN',
          pickSessionStatus: 'IDLE',
          lotteryEnabled: false,
          lotteryExecutedAt: null,
          roles: [],
          teams: [],
          participants: [
            { id: 'p_org', userId: 'org1', status: 'CONFIRMED', isCaptain: false, guest: null },
            { id: 'p_guest', userId: null, status: 'CONFIRMED', isCaptain: false, guest: { name: 'Alex' } },
          ],
        }),
      },
      participation: { delete: del },
    };
    await expect(
      roster.execute(tx, 'remove_players', { gameId: 'g1', participantIds: ['p_guest', 'p_guest'] }, 'org1', []),
    ).rejects.toMatchObject({ reason: 'INVALID_INPUT' });
    expect(del).not.toHaveBeenCalled();
  });

  test('delete_group uses deleteMany and throws NOT_FOUND when group does not exist', async () => {
    prisma.playerGroup.deleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(roster.run('delete_group', { name: 'missing' }, { id: 'u1' }, null)).rejects.toMatchObject({
      reason: 'NOT_FOUND',
    });
    prisma.playerGroup.deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(roster.run('delete_group', { name: 'exists' }, { id: 'u1' }, null)).resolves.toEqual({ ok: true });
  });
});

describe('P1-8: find_friends prevents probing legacy email-shaped names', () => {
  test('excludes email-shaped User.name from search query and results', async () => {
    prisma.friendship.findMany.mockResolvedValueOnce([
      { userAId: 'u1', userBId: 'u2' },
      { userAId: 'u1', userBId: 'u3' },
    ]);
    prisma.user.findMany.mockResolvedValueOnce([
      { id: 'u2', name: 'alice@secret.com' },
      { id: 'u3', name: 'Alice Cohen' },
    ]);

    const res = await gameActions.run('find_friends', { q: 'alice', limit: 10, offset: 0 }, { id: 'u1' }, null);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: { name: { contains: '@' } },
        }),
      }),
    );
    expect(res.items).toEqual([{ friendId: 'u3', name: 'Alice Cohen' }]);
  });
});
