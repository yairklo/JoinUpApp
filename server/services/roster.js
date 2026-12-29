const { createHash, randomBytes } = require('node:crypto');
const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const { lockGameRow } = require('../utils/gameRowLock');
const { areFriends, getGameAccess } = require('../utils/friendsOnlyAccess');
const { isAgeGateAllowed } = require('../utils/ageGatePolicy');
const { leaveUserChatRoom } = require('../utils/socketChatRooms');
const { publicDisplayName } = require('../utils/publicName');
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const id = z.string().trim().min(1).max(128);
const name = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^<>@\x00-\x1f]+$/);
const player = z.union([z.object({ name }).strict(), z.object({ friendId: id }).strict()]);
const players = z.array(player).min(1).max(100);
const schemas = {
  invite_manager: { gameId: id, participantId: id },
  respond_manager_invite: { gameId: id, accept: z.boolean() },
  revoke_manager: { gameId: id, participantId: id },
  set_claim_policy: { gameId: id, requireClaimApproval: z.boolean() },
  create_roster_link: { gameId: id },
  revoke_roster_link: { gameId: id },
  claim_options: { gameId: id, token: id, participantId: id.optional() },
  assign_captain: { gameId: id, participantId: id, isCaptain: z.boolean() },
  save_group: { name, players },
  list_groups: {},
  delete_group: { name },
  add_group: { gameId: id, name },
  invite_team_editor: { gameId: id, participantId: id },
  revoke_team_editor: { gameId: id, participantId: id },
  respond_team_invite: { gameId: id, accept: z.boolean() },
  set_teams: {
    gameId: id,
    version: id,
    teams: z
      .array(
        z
          .object({
            name,
            color: z.string().regex(/^#[a-fA-F0-9]{6}$/),
            participantIds: z.array(id).max(100),
          })
          .strict(),
      )
      .min(2)
      .max(32),
  },
  swap_players: { gameId: id, version: id, first: id, second: id },
  generate_teams: { gameId: id, count: z.number().int().min(2).max(16) },
  get_roster: { gameId: id },
  add_players: { gameId: id, players },
  remove_players: { gameId: id, version: id.optional(), participantIds: z.array(id).min(1).max(100) },
  copy_roster: { gameId: id, sourceGameId: id },
  create_claim_link: { gameId: id, participantId: id, delivery: z.literal('widget').optional() },
  revoke_claim_link: { gameId: id, participantId: id },
  request_claim: { gameId: id, participantId: id, token: id.optional() },
  list_claims: { gameId: id },
  review_claim: { gameId: id, claimId: id, approve: z.boolean() },
};
function check(ok, code = 'FORBIDDEN') {
  if (!ok) throw Object.assign(new Error(code), { reason: code });
}
async function unblocked(tx, a, b) {
  check(
    !(await tx.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: a, blockedId: b },
          { blockerId: b, blockedId: a },
        ],
      },
    })),
  );
}
async function attach(tx, gameId, userId) {
  await tx.chatParticipant.upsert({
    where: { userId_chatId: { userId, chatId: gameId } },
    create: { userId, chatId: gameId },
    update: {},
  });
}
async function insertPlayers(tx, game, actor, entries, after) {
  const gameId = game.id;
  const used = await tx.participation.count({
    where: { gameId, OR: [{ status: 'CONFIRMED' }, { status: 'PENDING', isWaitlistOffer: true }] },
  });
  check(used + entries.length <= game.maxPlayers, 'FULL');
  const added = [];
  for (const entry of entries) {
    const userId = entry.friendId;
    if (userId) {
      check(await areFriends(tx, actor, userId));
      await unblocked(tx, actor, userId);
      await unblocked(tx, game.organizerId, userId);
      check(await tx.user.findFirst({ where: { id: userId, deletedAt: null } }));
      await attach(tx, gameId, userId);
      after?.push((io) =>
        require('./gameService')
          .notifyRosterAddition({ userId, adderId: actor, game, io })
          .catch(() => console.error('Roster notification failed')),
      );
    }
    const seat = await tx.participation.create({
      data: { gameId, ...(userId ? { userId } : { guest: { create: { name: entry.name } } }) },
    });
    added.push(seat.id);
  }
  return { participantIds: added };
}
const include = {
  field: true,
  rosterLink: true,
  roles: true,
  participants: { include: { guest: true, user: { select: { name: true } } } },
  teams: true,
};
function manager(game, actor) {
  return game.organizerId === actor || game.roles.some((r) => r.userId === actor && r.role === 'MANAGER');
}
function version(game) {
  return hash([
    game.participants.map((p) => [p.id, p.userId, p.teamId, p.status]).sort(),
    game.teams.map((t) => t.id).sort(),
  ]);
}
async function linkAccount(tx, gameId, participantId, userId) {
  await tx.participation.update({ where: { id: participantId }, data: { userId } });
  await tx.guestSeat.delete({ where: { id: participantId } });
  await attach(tx, gameId, userId);
  return { state: 'CLAIMED', participantId };
}
async function execute(tx, op, input, actor, after) {
  const { gameId, participantId } = input;
  await lockGameRow(tx, gameId);
  const game = await tx.game.findUnique({ where: { id: gameId }, include });
  check(game, 'NOT_FOUND');
  const admin = manager(game, actor);

  const confirmed = game.participants.filter((p) => p.status === 'CONFIRMED');
  const self = confirmed.find((p) => p.userId === actor);
  const seat = confirmed.find((p) => p.id === participantId);
  const valid = (link) =>
    !!input.token && link?.tokenHash === hash(input.token) && link.expiresAt > new Date();
  const personal = valid(seat?.guest);
  const group = valid(game.rosterLink);
  if (op === 'claim_options' || op === 'request_claim') {
    if (input.token) check(personal || group);
    else check(game.requireClaimApproval && (await getGameAccess(tx, game, actor)) === 'FULL');
    if (op === 'claim_options') {
      check(game.status === 'OPEN', 'ROSTER_LOCKED');
      await unblocked(tx, actor, game.organizerId);
      return {
        requireClaimApproval: game.requireClaimApproval,
        players: confirmed
          .filter((p) => p.guest && (group || p.id === participantId))
          .map((p) => ({ participantId: p.id, name: p.guest?.name })),
      };
    }
  } else check(admin || self);
  if (op === 'get_roster') {
    return {
      managerInvitation: self?.managerInviteFrom === game.organizerId,
      requireClaimApproval: game.requireClaimApproval,
      teamInvitation: (self?.teamInviteFrom && !self.teamEditor) || false,
      canManageRoster: admin,
      canEditTeams: admin || !!self?.teamEditor,
      version: version(game),
      teams: game.teams.map(({ id, name, color }) => ({ id, name, color })),
      players: confirmed.map((p) => ({
        participantId: p.id,
        name: p.guest?.name || publicDisplayName(p.user?.name),
        teamId: p.teamId,
        isCaptain: p.isCaptain,
        teamEditor: p.teamEditor,
        guest: !!p.guest,
      })),
    };
  }
  if (op === 'list_claims') {
    check(admin);
    const rows = await tx.seatClaim.findMany({
      where: { seatId: { in: confirmed.map((p) => p.id) } },
      include: { user: { select: { name: true } } },
      take: 100,
    });
    return {
      claims: rows.map((c) => ({
        claimId: c.id,
        participantId: c.seatId,
        name: publicDisplayName(c.user.name),
        userId: c.userId,
      })),
    };
  }
  check(
    game.status === 'OPEN' &&
      ['IDLE', 'COMPLETED'].includes(game.pickSessionStatus) &&
      (!game.lotteryEnabled || game.lotteryExecutedAt),
    'ROSTER_LOCKED',
  );
  if (op === 'request_claim') {
    check(seat?.guest);
    await unblocked(tx, actor, game.organizerId);
    check(!game.participants.some((p) => p.userId === actor), 'ALREADY_ON_ROSTER');
    if ((personal || group) && !game.requireClaimApproval)
      return linkAccount(tx, gameId, participantId, actor);
    const claim = await tx.seatClaim.upsert({
      where: { seatId_userId: { seatId: participantId, userId: actor } },
      create: { seatId: participantId, userId: actor },
      update: { createdAt: new Date() },
    });
    if (personal)
      await tx.guestSeat.update({ where: { id: participantId }, data: { tokenHash: null, expiresAt: null } });
    return { claimId: claim.id, state: 'PENDING' };
  }
  if (op === 'respond_manager_invite') {
    check(self?.managerInviteFrom === game.organizerId && actor !== game.organizerId);
    if (input.accept) {
      await unblocked(tx, actor, game.organizerId);
      await tx.gameRole.upsert({
        where: { gameId_userId: { gameId, userId: actor } },
        create: { gameId, userId: actor, role: 'MANAGER' },
        update: { role: 'MANAGER' },
      });
    }
    await tx.participation.update({ where: { id: self.id }, data: { managerInviteFrom: null } });
    return { accepted: input.accept };
  }
  if (op === 'invite_manager' || op === 'revoke_manager') {
    check(actor === game.organizerId && seat?.userId && seat.userId !== actor);
    const invite = op === 'invite_manager';
    if (invite) await unblocked(tx, actor, seat.userId);
    else await tx.gameRole.deleteMany({ where: { gameId, userId: seat.userId, role: 'MANAGER' } });
    await tx.participation.update({
      where: { id: seat.id },
      data: { managerInviteFrom: invite ? actor : null },
    });
    return { invited: invite };
  }
  if (op === 'respond_team_invite') {
    check(self?.teamInviteFrom === game.organizerId);
    await unblocked(tx, actor, game.organizerId);
    await tx.participation.update({
      where: { id: self.id },
      data: { teamEditor: input.accept, teamInviteFrom: input.accept ? game.organizerId : null },
    });
    return { accepted: input.accept };
  }
  if (op === 'invite_team_editor' || op === 'revoke_team_editor') {
    check(actor === game.organizerId && seat?.userId && seat.userId !== actor);
    const invite = op === 'invite_team_editor';
    if (invite) await unblocked(tx, actor, seat.userId);
    await tx.participation.update({
      where: { id: seat.id },
      data: { teamInviteFrom: invite ? actor : null, teamEditor: false },
    });
    return { invited: invite };
  }
  if (['set_teams', 'swap_players', 'generate_teams'].includes(op)) {
    check(admin || (self?.teamEditor && self.teamInviteFrom === game.organizerId));
    if (!admin) await unblocked(tx, actor, game.organizerId);
    check(game.pickSessionStatus === 'IDLE', 'ROSTER_LOCKED');
    if (op === 'generate_teams') {
      check(confirmed.length >= input.count, 'INVALID_INPUT');
      const teams = Array.from({ length: input.count }, (_, i) => ({
        name: 'Team ' + (i + 1),
        color: '#' + (((i + 1) * 928371) % 16777216).toString(16).padStart(6, '0'),
        participantIds: [],
      }));
      const pool = [...confirmed];
      while (pool.length) {
        const [p] = pool.splice(require('crypto').randomInt(pool.length), 1);
        teams[pool.length % teams.length].participantIds.push(p.id);
      }
      return {
        preview: true,
        hint: 'Call set_teams with gameId, version, teams and a new idempotencyKey to save this split.',
        version: version(game),
        teams,
      };
    }
    check(input.version === version(game), 'STALE_ROSTER');
    if (op === 'swap_players') {
      const a = confirmed.find((p) => p.id === input.first),
        b = confirmed.find((p) => p.id === input.second);
      check(a && b && a.id !== b.id, 'INVALID_INPUT');
      for (const [p, q] of [
        [a, b],
        [b, a],
      ])
        await tx.participation.update({ where: { id: p.id }, data: { teamId: q.teamId } });
      return { swapped: true };
    }
    const ids = input.teams.flatMap((t) => t.participantIds);
    check(
      ids.length === new Set(ids).size && ids.every((x) => confirmed.some((p) => p.id === x)),
      'INVALID_INPUT',
    );
    await tx.participation.updateMany({ where: { gameId }, data: { teamId: null } });
    await tx.team.deleteMany({ where: { gameId } });
    for (const { name, color, participantIds } of input.teams) {
      const team = await tx.team.create({ data: { gameId, name, color } });
      await tx.participation.updateMany({
        where: { gameId, id: { in: participantIds } },
        data: { teamId: team.id },
      });
    }
    return { updated: true };
  }
  check(admin);
  if (op === 'assign_captain') {
    check(seat?.userId);
    await tx.participation.update({ where: { id: seat.id }, data: { isCaptain: input.isCaptain } });
    return { isCaptain: input.isCaptain };
  }
  if (op === 'set_claim_policy') {
    await tx.game.update({
      where: { id: gameId },
      data: { requireClaimApproval: input.requireClaimApproval },
    });
    return { requireClaimApproval: input.requireClaimApproval };
  }
  if (op === 'create_roster_link' || op === 'revoke_roster_link') {
    await tx.rosterLink.deleteMany({ where: { gameId } });
    if (op === 'revoke_roster_link') return { revoked: true };
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 86400000);
    await tx.rosterLink.create({ data: { gameId, tokenHash: hash(token), expiresAt } });
    return {
      href:
        (process.env.MCP_WEB_ORIGIN || 'https://join-up-app.vercel.app') +
        '/claim#' +
        new URLSearchParams({ gameId, token }),
      expiresAt,
    };
  }
  if (op === 'add_group') {
    const group = await tx.playerGroup.findUnique({
      where: { ownerId_name: { ownerId: actor, name: input.name } },
    });
    check(group, 'NOT_FOUND');
    return insertPlayers(tx, game, actor, players.parse(group.players), after);
  }
  if (op === 'add_players') return insertPlayers(tx, game, actor, input.players, after);
  if (op === 'copy_roster') {
    const source = await tx.game.findUnique({ where: { id: input.sourceGameId }, include });
    check(source && manager(source, actor) && source.id !== gameId);
    const entries = source.participants
      .filter(
        (p) =>
          p.status === 'CONFIRMED' && (!p.userId || !game.participants.some((s) => s.userId === p.userId)),
      )
      .filter((p) => p.userId || p.guest?.name)
      .map((p) => (p.userId ? { friendId: p.userId } : { name: p.guest?.name }));
    return insertPlayers(tx, game, actor, players.parse(entries), after);
  }
  if (op === 'remove_players') {
    check(new Set(input.participantIds).size === input.participantIds.length, 'INVALID_INPUT');
    if (input.version) check(input.version === version(game), 'STALE_ROSTER');
    for (const target of input.participantIds) {
      const p = confirmed.find((s) => s.id === target);
      check(
        p && !p.isCaptain && p.userId !== game.organizerId && !game.roles.some((r) => r.userId === p.userId),
      );
      await tx.participation.delete({ where: { id: p.id } });
      if (p.userId) {
        await tx.chatParticipant.deleteMany({ where: { chatId: gameId, userId: p.userId } });
        after.push((io) => leaveUserChatRoom(io, p.userId, gameId));
      }
      const next = await tx.participation.findFirst({
        where: { gameId, status: 'WAITLISTED' },
        orderBy: { createdAt: 'asc' },
      });
      if (next) after.push((io) => require('./gameService').notifyWaitlistOffer(gameId, next, io));
      if (next)
        await tx.participation.update({
          where: { id: next.id },
          data: { status: 'PENDING', isWaitlistOffer: true },
        });
    }
    return { removed: input.participantIds.length };
  }
  if (op === 'create_claim_link' || op === 'revoke_claim_link') {
    check(seat?.guest);
    const token = op === 'create_claim_link' ? randomBytes(32).toString('base64url') : null;
    const expiresAt = token ? new Date(Date.now() + 86400000) : null;
    await tx.guestSeat.update({
      where: { id: participantId },
      data: { tokenHash: token ? hash(token) : null, expiresAt },
    });
    return token
      ? {
          href:
            (process.env.MCP_WEB_ORIGIN || 'https://join-up-app.vercel.app') +
            '/claim#' +
            new URLSearchParams({ gameId, participantId, token }),
          expiresAt,
        }
      : { revoked: true };
  }
  if (op === 'review_claim') {
    const c = await tx.seatClaim.findUnique({ where: { id: input.claimId }, include: { user: true } });
    check(c && confirmed.some((p) => p.id === c.seatId && p.guest));
    if (!input.approve) {
      await tx.seatClaim.delete({ where: { id: c.id } });
      return { state: 'REJECTED' };
    }
    check(!c.user.deletedAt && isAgeGateAllowed(c.user));
    await unblocked(tx, game.organizerId, c.userId);
    await unblocked(tx, actor, c.userId);
    check(!game.participants.some((p) => p.userId === c.userId), 'ALREADY_ON_ROSTER');
    return linkAccount(tx, gameId, c.seatId, c.userId);
  }
  check(false);
}
async function run(op, input, user, io) {
  if (['save_group', 'list_groups', 'delete_group'].includes(op)) {
    const ownerId = user.id;
    const where = { ownerId_name: { ownerId, name: input.name } };
    if (op === 'list_groups')
      return {
        groups: await prisma.playerGroup.findMany({
          where: { ownerId },
          select: { name: true, players: true },
          take: 20,
          orderBy: { name: 'asc' },
        }),
      };
    if (op === 'save_group')
      await prisma.playerGroup.upsert({
        where,
        create: { ownerId, ...input },
        update: { players: input.players },
      });
    else {
      const { count } = await prisma.playerGroup.deleteMany({ where: { ownerId, name: input.name } });
      check(count > 0, 'NOT_FOUND');
    }
    return { ok: true };
  }
  const after = [];
  const result = await prisma.$transaction((tx) => execute(tx, op, input, user.id, after), {
    timeout: 20000,
  });
  for (const fn of after) fn(io);
  if (
    result.state === 'CLAIMED' ||
    ![
      'claim_options',
      'create_roster_link',
      'revoke_roster_link',
      'generate_teams',
      'get_roster',
      'list_claims',
      'request_claim',
      'create_claim_link',
      'revoke_claim_link',
    ].includes(op)
  ) {
    require('./rosterWake').nudgeAfterRosterCommit();
    require('./gameService')
      .broadcastGameUpdate(io, input.gameId)
      .catch(() => console.error('Roster refresh failed'));
  }
  return result;
}
module.exports = { manager, schemas, run, insertPlayers, players, id, name, check, hash, execute, version };
