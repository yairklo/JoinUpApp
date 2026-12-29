const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const { publicDisplayName } = require('../utils/publicName');
const { id, name, players, check, manager } = require('./roster');
const sport = z.enum(['SOCCER', 'BASKETBALL', 'TENNIS']);
// ISO time with an offset. Seconds are optional and the offset may omit its colon: z.iso.datetime()
// in zod 4 rejects both, and MCP clients that worked with zod 3 send them.
const startTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)$/)
  .refine((value) => z.iso.date().safeParse(value.slice(0, 10)).success, 'Invalid date')
  .meta({ format: 'date-time' });
const page = {
  limit: z.number().int().min(1).max(20).default(5),
  offset: z.number().int().min(0).max(1000).default(0),
};
const schemas = {
  update_game: {
    gameId: id,
    title: name.optional(),
    start: startTime.optional(),
    duration: z.number().positive().max(24).optional(),
    description: z.string().max(1000).optional(),
  },
  duplicate_game: {
    gameId: id,
    start: startTime,
    copyRoster: z.boolean().default(false),
  },
  share_game: { gameId: id },
  find_games: {
    q: id.optional(),
    city: id.optional(),
    sport: sport.optional(),
    date: z.string().date().optional(),
    dateFrom: z.string().date().optional(),
    dateTo: z.string().date().optional(),
    startAfter: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    openSpotsOnly: z.boolean().optional(),
    minOpenSpots: z.number().int().nonnegative().optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    radiusKm: z.number().finite().positive().optional(),
    fieldId: id.optional(),
    isOpenToJoin: z.boolean().optional(),
    ...page,
    offset: z.number().int().nonnegative().safe().default(0),
  },
  get_game: { gameId: id },
  find_fields: { location: id.optional(), type: z.enum(['OPEN', 'CLOSED']).optional(), ...page },
  get_field_activity: { fieldId: id },
  report_field_activity: { fieldId: id, busyLevel: z.number().int().min(1).max(5) },
  find_friends: { q: id.optional(), ...page },
  join_game: { gameId: id },
  cancel_game: { gameId: id, confirm: z.literal(true) },
  leave_game: { gameId: id, successorId: id.optional(), confirm: z.literal(true) },
  send_game_message: { gameId: id, text: z.string().trim().min(1).max(1000), confirm: z.literal(true) },
  create_game_with_roster: {
    requireClaimApproval: z.boolean().default(false),
    fieldId: id,
    title: name,
    sport,
    start: startTime,
    duration: z.number().positive().max(24),
    maxPlayers: z.number().int().min(2).max(100),
    isOpenToJoin: z.boolean(),
    isFriendsOnly: z.boolean(),
    players: players.optional(),
  },
};
const web = () => process.env.MCP_WEB_ORIGIN || 'https://join-up-app.vercel.app';
function card(g) {
  const {
    id,
    title,
    sport,
    start,
    currentPlayers,
    maxPlayers,
    viewerParticipationStatus,
    isOpenToJoin,
    joinPolicy,
  } = g;
  return {
    id,
    title,
    sport,
    start,
    currentPlayers,
    maxPlayers,
    viewerParticipationStatus,
    isOpenToJoin,
    joinPolicy,
    href: web() + '/games/' + encodeURIComponent(id),
  };
}
// Fixed, pre-authorized operations only. Capture the existing route's JSON result
// to retain membership, moderation, notification and waitlist behavior.
async function call(handler, user, io, id, body, query = {}) {
  let status = 200,
    result;
  await handler(
    { user, io, params: { id }, body, query },
    {
      status(n) {
        status = n;
        return this;
      },
      json(data) {
        result = data;
      },
    },
  );
  if (
    status >= 400 &&
    [
      'NO_CONFIRMED_SUCCESSOR',
      'INVALID_SUCCESSOR',
      'LEAVE_CONFLICT',
      'SUCCESSOR_REQUIRED',
      'NOT_ON_ROSTER',
      'GAME_NOT_OPEN',
    ].includes(result?.code)
  ) {
    check(false, result.code);
  }
  check(
    status < 400 && result,
    status === 429
      ? 'RATE_LIMITED'
      : status === 403
        ? 'FORBIDDEN'
        : status === 404
          ? 'NOT_FOUND'
          : 'ACTION_REJECTED',
  );
  return result;
}
async function run(op, args, user, io) {
  const { gameId, fieldId, limit, offset } = args;
  const service = require('./gameService');
  const slice = (items) => ({
    items: items.slice(offset, offset + limit),
    nextOffset: items.length > offset + limit ? offset + limit : null,
  });
  switch (op) {
    case 'update_game':
      return card(await service.patchGame(gameId, args, user.id, io));
    case 'share_game':
      return { href: card(await service.getGameById(gameId, user.id)).href };
    case 'duplicate_game': {
      const source = await prisma.game.findUnique({
        where: { id: gameId },
        include: { roles: true, participants: { include: { guest: true } } },
      });
      check(source && manager(source, user.id));
      const {
        fieldId,
        title,
        sport,
        duration,
        maxPlayers,
        isOpenToJoin,
        isFriendsOnly,
        requireClaimApproval,
        joinPolicy,
        friendsOnlyLinkPolicy,
        price,
        description,
        teamSize,
      } = source;
      const entries = args.copyRoster
        ? source.participants
            .filter((p) => p.status === 'CONFIRMED' && p.userId !== user.id && (p.userId || p.guest?.name))
            .map((p) => (p.userId ? { friendId: p.userId } : { name: p.guest?.name }))
        : [];
      check(entries.length + 1 <= maxPlayers, 'FULL');
      const created = await service.createGame(
        {
          fieldId,
          title,
          sport,
          duration,
          maxPlayers,
          isOpenToJoin,
          isFriendsOnly,
          requireClaimApproval,
          joinPolicy,
          friendsOnlyLinkPolicy,
          price,
          description,
          teamSize,
          start: args.start,
        },
        user,
        io,
        entries,
      );
      return card(service.mapGameForClient(created, user.id));
    }
    case 'find_games': {
      const games = await service.searchGames(args, user?.id, { ranked: true, isAdmin: user?.isAdmin });
      const items = games.slice(0, limit).map((game) => ({
        ...card(game),
        city: game.city,
        fieldName: game.fieldName,
        openSpots: game.openSpots,
        ...(game.distanceKm != null && { distanceKm: Number(game.distanceKm.toFixed(2)) }),
      }));
      return { items, nextOffset: games.length > limit ? offset + limit : null };
    }
    case 'get_game':
      return card(await service.getGameById(gameId, user?.id));
    case 'find_fields': {
      const rows = await call(require('../routes/fields').operations.search, user, io, null, {}, args);
      return slice(
        rows.map(({ id, name, city, location }) => ({
          id,
          name,
          city,
          location,
          href: web() + '/fields/' + encodeURIComponent(id),
        })),
      );
    }
    case 'get_field_activity': {
      const data = await call(require('../routes/fields').operations.analytics, user, io, fieldId, {});
      const { dayOfWeek, hour } = require('../utils/timezone').getJerusalemDayHour();
      const latest = await prisma.fieldReport.findFirst({
        where: { fieldId },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, busyLevel: true },
      });
      return {
        latest,
        historicalAtCurrentHour: data.busyProfile[dayOfWeek][hour],
        reportWindowDays: data.reportWindowDays,
      };
    }
    case 'report_field_activity':
      return call(require('../routes/fields').operations.report, user, io, fieldId, args);
    case 'find_friends': {
      const rows = await prisma.friendship.findMany({
        where: { OR: [{ userAId: user.id }, { userBId: user.id }] },
        select: { userAId: true, userBId: true },
      });
      const ids = rows.map((r) => (r.userAId === user.id ? r.userBId : r.userAId));
      const friends = await prisma.user.findMany({
        where: {
          id: { in: ids },
          deletedAt: null,
          ...(args.q
            ? {
                name: { contains: args.q, mode: 'insensitive' },
                NOT: { name: { contains: '@' } },
              }
            : {}),
        },
        select: { id: true, name: true },
        orderBy: { id: 'asc' },
      });
      const needle = args.q ? args.q.toLowerCase() : null;
      const visible = friends
        .map((f) => ({ friendId: f.id, name: publicDisplayName(f.name) }))
        .filter((f) => !needle || (f.name && f.name.toLowerCase().includes(needle)));
      return slice(visible);
    }
    case 'create_game_with_roster': {
      const { players = [], ...payload } = args;
      check(players.length + 1 <= payload.maxPlayers, 'FULL');
      const game = await service.createGame(payload, user, io, players);
      return card(service.mapGameForClient(game, user.id));
    }
    case 'join_game':
      return card(await call(require('../routes/gameRoster').operations.join, user, io, gameId, args));
    case 'cancel_game': {
      // Never pass the REST admin override through this organizer-only tool.
      const game = await service.cancelGame(gameId, user.id, false, io);
      return { gameId, status: game.status };
    }
    case 'leave_game': {
      await call(require('../routes/gameRoster').operations.leave, user, io, gameId, args);
      return { left: true };
    }
    case 'send_game_message': {
      check(
        await prisma.participation.findFirst({ where: { gameId, userId: user.id, status: 'CONFIRMED' } }),
      );
      const message = await call(require('../routes/messages').operations.send, user, io, gameId, {
        roomId: gameId,
        text: args.text,
      });
      return { id: message.id, status: message.status };
    }
    default:
      check(false);
  }
}
module.exports = { schemas, run };
