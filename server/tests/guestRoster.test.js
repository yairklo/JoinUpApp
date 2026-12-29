const { randomUUID } = require('node:crypto');
const { prisma } = require('../lib/prisma');
const { LEGAL_VERSION } = require('../shared/ageGate');
const { invoke } = require('../services/rosterActions');
const { deleteGame, getGameById } = require('../services/gameService');
const { buildPickSessionState } = require('../services/pickSessionService');
const users = ['owner', 'guest', 'other', 'friend'].map((name) => ({ id: randomUUID(), name }));
const [owner, guest, other, friend] = users;
const write = (op, args, actor = owner) => invoke(op, { idempotencyKey: randomUUID(), ...args }, actor);
const games = [];
let field;
beforeAll(async () => {
  await prisma.user.createMany({
    data: users.map((u) => ({
      ...u,
      birthDate: new Date('1990-01-01'),
      termsVersion: LEGAL_VERSION,
      termsAcceptedAt: new Date(),
    })),
  });
  await prisma.friendship.create({ data: { userAId: owner.id, userBId: friend.id } });
  field = await prisma.field.create({
    data: {
      name: 'guest roster test',
      location: 'test',
      city: 'test',
      price: 0,
      rating: 5,
      type: 'OPEN',
      available: false,
    },
  });
});
afterAll(async () => {
  for (const gameId of games) await deleteGame(gameId, owner.id, false);
  const ids = users.map((u) => u.id);
  await prisma.friendship.deleteMany({ where: { userAId: owner.id } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  if (field) await prisma.field.delete({ where: { id: field.id } });
  await prisma.$disconnect();
});
async function create(options = {}) {
  const game = await write('create_game_with_roster', {
    fieldId: field.id,
    title: 'test',
    start: new Date(Date.now() + 86400000).toISOString(),
    duration: 1,
    sport: 'SOCCER',
    maxPlayers: 5,
    isOpenToJoin: true,
    isFriendsOnly: false,
    players: [{ friendId: friend.id }, { name: 'Alex' }],
    ...options,
  });
  games.push(game.id);
  expect(game.currentPlayers).toBe(3);
  const gameId = game.id;
  const roster = () => invoke('get_roster', { gameId }, owner);
  const r = await roster();
  return { gameId, roster, participantId: r.players.find((x) => x.guest).participantId };
}
function params(link) {
  return Object.fromEntries(new URLSearchParams(new URL(link.href).hash.slice(1)));
}
test('personal link claims immediately, keeps team and participant, rejects second use', async () => {
  const { gameId, participantId, roster } = await create();
  const { preview, hint, ...proposal } = await invoke('generate_teams', { gameId, count: 2 }, owner);
  expect(preview).toBe(true);
  expect(hint).toContain('set_teams');
  expect((await roster()).teams).toEqual([]);
  await write('set_teams', { gameId, ...proposal });
  await expect(write('set_teams', { gameId, ...proposal })).rejects.toMatchObject({ reason: 'STALE_ROSTER' });
  const teamId = (await roster()).players.find((x) => x.guest).teamId;
  const link = params(await write('create_claim_link', { gameId, participantId }));
  expect((await invoke('claim_options', link, guest)).players).toHaveLength(1);
  await expect(write('request_claim', link, guest)).resolves.toEqual({ state: 'CLAIMED', participantId });
  await expect(write('request_claim', link, other)).rejects.toMatchObject({ reason: 'FORBIDDEN' });
  expect(await prisma.participation.findUnique({ where: { id: participantId } })).toMatchObject({
    userId: guest.id,
    teamId,
  });
  expect(await prisma.chatParticipant.count({ where: { chatId: gameId, userId: guest.id } })).toBe(1);
  await write('invite_team_editor', { gameId, participantId });
  await write('respond_team_invite', { gameId, accept: true }, guest);
  await invoke('generate_teams', { gameId, count: 2 }, guest);
  await expect(write('add_players', { gameId, players: [{ name: 'a' }] }, guest)).rejects.toMatchObject({
    reason: 'FORBIDDEN',
  });
});
test('manager can opt in to approval and revoke shared links', async () => {
  const { gameId, participantId } = await create();
  const link = params(await write('create_roster_link', { gameId }));
  await write('set_claim_policy', { gameId, requireClaimApproval: true });
  const claim = await write('request_claim', { ...link, participantId }, guest);
  expect(claim.state).toBe('PENDING');
  expect((await prisma.participation.findUnique({ where: { id: participantId } })).userId).toBeNull();
  await expect(
    write('review_claim', { gameId, claimId: claim.claimId, approve: true }, other),
  ).rejects.toMatchObject({ reason: 'FORBIDDEN' });
  await write('review_claim', { gameId, claimId: claim.claimId, approve: true });
  await write('revoke_roster_link', { gameId });
  await expect(invoke('claim_options', link, other)).rejects.toMatchObject({ reason: 'FORBIDDEN' });
});
test('group link can claim only once per seat under contention', async () => {
  const { gameId, participantId } = await create();
  const link = params(await write('create_roster_link', { gameId }));
  const outcomes = await Promise.allSettled(
    [guest, other].map((u) => write('request_claim', { ...link, participantId }, u)),
  );
  expect(outcomes.filter((o) => o.status === 'fulfilled' && o.value.state === 'CLAIMED')).toHaveLength(1);
});
test('private groups, transactional rollback, idempotency and seat limits', async () => {
  const { gameId, roster } = await create();
  await write('save_group', { name: 'group', players: [{ name: 'a' }, { name: 'b' }] });
  expect((await invoke('list_groups', {}, other)).groups).toHaveLength(0);
  await expect(
    write('add_players', { gameId, players: [{ name: 'a' }, { friendId: other.id }] }),
  ).rejects.toMatchObject({ reason: 'FORBIDDEN' });
  expect((await roster()).players).toHaveLength(3);
  const args = { name: 'group', gameId, idempotencyKey: randomUUID() };
  await write('add_group', args);
  await expect(write('add_group', args)).resolves.toMatchObject({ replayed: true });
  await expect(write('add_group', { ...args, name: 'changed' })).rejects.toMatchObject({
    reason: 'KEY_CONFLICT',
  });
  await expect(write('add_players', { gameId, players: [{ name: 'extra' }] })).rejects.toMatchObject({
    reason: 'FULL',
  });
  expect((await roster()).players).toHaveLength(5);
});
test('manager role requires acceptance, can be revoked and duplicate copies guest seats', async () => {
  const { gameId, roster } = await create();
  const participantId = (await roster()).players.find((p) => p.name === 'friend').participantId;
  await write('invite_manager', { gameId, participantId });
  await expect(invoke('list_claims', { gameId }, friend)).rejects.toMatchObject({ reason: 'FORBIDDEN' });
  await write('respond_manager_invite', { gameId, accept: true }, friend);
  expect(await invoke('list_claims', { gameId }, friend)).toEqual({ claims: [] });
  await write('revoke_manager', { gameId, participantId });
  await expect(invoke('list_claims', { gameId }, friend)).rejects.toMatchObject({ reason: 'FORBIDDEN' });
  const copy = await write('duplicate_game', {
    gameId,
    start: new Date(Date.now() + 172800000).toISOString(),
    copyRoster: true,
  });
  games.push(copy.id);
  expect(copy.currentPlayers).toBe(3);
  const copied = await invoke('get_roster', { gameId: copy.id }, owner);
  expect(copied.players.find((p) => p.guest).name).toBe('Alex');
});
test('field report uses the existing throttle and search stays public', async () => {
  const args = { fieldId: field.id, busyLevel: 3 };
  expect((await write('report_field_activity', args)).throttled).toBe(false);
  expect((await write('report_field_activity', args)).throttled).toBe(true);
  const result = await invoke('get_field_activity', { fieldId: field.id }, owner);
  expect(result.latest.busyLevel).toBe(3);
  await prisma.fieldReport.deleteMany({ where: { fieldId: field.id } });
  const list = await invoke('find_games', { fieldId: field.id }, null);
  expect(list.items.length).toBeGreaterThan(0);
  expect(JSON.stringify(list)).not.toContain('Alex');
});
test('a concurrent claim prevents removal from a stale manager screen', async () => {
  const { gameId, participantId, roster } = await create();
  const { version } = await roster();
  const link = params(await write('create_claim_link', { gameId, participantId }));
  await write('request_claim', link, guest);
  await expect(
    write('remove_players', { gameId, participantIds: [participantId], version }),
  ).rejects.toMatchObject({ reason: 'STALE_ROSTER' });
});

test('only the organizer can confirm cancellation, and repeated cancellation is safe', async () => {
  const { gameId } = await create();
  const args = { gameId, confirm: true };
  await expect(write('leave_game', args)).rejects.toMatchObject({ reason: 'SUCCESSOR_REQUIRED' });
  await expect(write('leave_game', { ...args, successorId: other.id })).rejects.toMatchObject({
    reason: 'INVALID_SUCCESSOR',
  });
  await expect(write('cancel_game', { gameId })).rejects.toThrow();
  await expect(write('cancel_game', args, { ...friend, isAdmin: true })).rejects.toMatchObject({
    status: 403,
  });
  for (let i = 0; i < 2; i++) {
    await expect(write('cancel_game', args)).resolves.toEqual({ gameId, status: 'CANCELLED' });
  }
  await expect(write('leave_game', args)).rejects.toMatchObject({ reason: 'GAME_NOT_OPEN' });
});

test('removing a guest deletes its active personal token and prevents redemption', async () => {
  const { gameId, participantId } = await create();
  const link = params(await write('create_claim_link', { gameId, participantId }));
  expect((await invoke('claim_options', link, guest)).players).toHaveLength(1);
  await write('remove_players', { gameId, participantIds: [participantId] });
  expect(await prisma.guestSeat.findUnique({ where: { id: participantId } })).toBeNull();
  await expect(write('request_claim', link, guest)).rejects.toMatchObject({ reason: 'FORBIDDEN' });
});

test('find_games combines date, sport, venue, capacity and geo before paging, without private leaks', async () => {
  const title = randomUUID();
  const at = (hour) => new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 10, hour)).toISOString();
  const day = at(10).slice(0, 10);
  const createAt = async (hour, lng, options = {}) => {
    const { gameId } = await create({ title, start: at(hour), ...options });
    await prisma.game.update({ where: { id: gameId }, data: { customLat: 32, customLng: lng } });
    return gameId;
  };
  const far = await createAt(11, 34.82);
  const near = await createAt(14, 34.81);
  const hidden = await createAt(12, 34.8, { isFriendsOnly: true });
  await createAt(13, 34.8, { maxPlayers: 3 });
  await createAt(9, 34.8);
  await createAt(15, 35.5);
  const filters = {
    dateFrom: day,
    dateTo: day,
    startAfter: '13:00',
    city: 'test',
    q: title,
    fieldId: field.id,
    sport: 'SOCCER',
    lat: 32,
    lng: 34.8,
    radiusKm: 4,
    minOpenSpots: 2,
    limit: 1,
  };
  const page = await invoke('find_games', filters, null);
  expect(page.items[0]).toMatchObject({ id: near, openSpots: 2 });
  expect(page.items[0].distanceKm).toBeCloseTo(0.94, 1);
  expect(page.items[0]).not.toHaveProperty('participants');
  expect(page.nextOffset).toBe(1);
  const next = await invoke('find_games', { ...filters, offset: page.nextOffset }, other);
  expect(next.items.map((g) => g.id)).toEqual([far]);
  expect(next.nextOffset).toBeNull();
  expect((await invoke('find_games', filters, owner)).items[0].id).toBe(hidden);
  expect((await invoke('find_games', { ...filters, sport: 'TENNIS' }, owner)).items).toEqual([]);
});

test('MCP cannot implicitly delete a solo game, even with an arbitrary successor', async () => {
  const { gameId, roster } = await create();
  const participantIds = (await roster()).players
    .filter((p) => p.guest || p.name === 'friend')
    .map((p) => p.participantId);
  await write('remove_players', { gameId, participantIds });
  await expect(write('leave_game', { gameId, confirm: true, successorId: other.id })).rejects.toMatchObject({
    reason: 'NO_CONFIRMED_SUCCESSOR',
  });
  expect((await roster()).players).toHaveLength(1);
});

test('ranked availability respects guest windows and lotteries', async () => {
  const title = randomUUID();
  const { gameId } = await create({ title });
  const filters = { q: title, openSpotsOnly: true };
  await prisma.game.update({
    where: { id: gameId },
    data: { membersOnlyPriority: true, guestRegistrationOpensAt: new Date(Date.now() + 3600000) },
  });
  expect((await invoke('find_games', filters, null)).items).toEqual([]);
  expect((await invoke('find_games', filters, owner)).items).toHaveLength(1);
  await prisma.game.update({ where: { id: gameId }, data: { lotteryEnabled: true } });
  expect((await invoke('find_games', filters, owner)).items).toEqual([]);
});
test('guest names reach managers and confirmed players only, on every roster read', async () => {
  const { gameId, participantId } = await create();
  const key = 'guest:' + participantId;
  const nameFor = async (viewerId) =>
    (await getGameById(gameId, viewerId)).participants.find((p) => p.id === key).name;

  expect(await nameFor(owner.id)).toBe('Alex');
  expect(await nameFor(friend.id)).toBe('Alex');
  expect(await nameFor(other.id)).toBe('אורח');
  expect(await nameFor(undefined)).toBe('אורח');

  // A manager who is not on the roster still sees names.
  await prisma.gameRole.create({ data: { gameId, userId: other.id, role: 'MANAGER' } });
  expect(await nameFor(other.id)).toBe('Alex');

  const state = await buildPickSessionState(gameId, owner.id);
  expect(state.bench).toContainEqual({ id: key, name: 'Alex', avatar: null });
});
