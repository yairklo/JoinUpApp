const { searchWindow, rankGames } = require('./gameSearch');
const { playerKey, participantName, canSeeGuestNames, guestNameInclude } = require('../utils/participantIdentity');
const { SportType } = require('@prisma/client');
const { getBlockedEitherWayIds } = require('../utils/blocks');
const { NotificationService } = require('./notificationService');
const {
  getActiveGameStartCutoff,
  buildActiveGameStartFilter,
  parseJerusalemTimeToUTC,
  formatJerusalemTime,
  formatJerusalemDate,
  getJerusalemDayHour,
} = require('../utils/timezone');
const {
  isGameRatingEligible,
  isConfirmedParticipant,
} = require('../utils/ratings');
const { safeUpsertUserFromAuth } = require('../utils/userSync');
const { notifyUserAddedToGame, notifyUserRemovedFromGame } = require('../utils/addedToGameNotification');
const notifCopy = require('../utils/notificationCopy');
const { sanitizeFreeText } = require('../utils/sanitize');
const { prismaFieldCityFilter } = require('../utils/cityAliases');
const { cityMatchKeys } = require('../utils/notificationPrefs');
const { getFriendIds: getFriendIdsFor } = require('../utils/friends');
const {
  getGameAccess, applyViewerAccess, normalizeLinkPolicy, organizerIsFriendWhere, isGameFriendsOnlyNow,
} = require('../utils/friendsOnlyAccess');
const gameScheduler = require('./gameScheduler');
const {
  guestGameData,
  isGameInsider,
  isGuestWindowClosed,
  isGuestWindowOrderValid,
  isValidGuestOpenHours,
  pickWelcomeMessage,
} = require('../utils/membersGuests');

// Defense-in-depth limits for free-text fields written by end users. React auto-escapes these
// on render (games/[id]/page.tsx, GameHeaderCard, GameDetailsEditor all use plain JSX
// interpolation / controlled-input `value` props, never dangerouslySetInnerHTML), but other
// consumers of the same data -- push notifications, chat/email digests -- may not, so we strip
// HTML tags and cap length here before anything reaches Prisma.
const TITLE_MAX_LENGTH = 200;
const DESCRIPTION_MAX_LENGTH = 2000;
const FIELD_NAME_MAX_LENGTH = 200;
const FIELD_LOCATION_MAX_LENGTH = 300;

async function sendAutoWelcomeMessage(game, newPlayerId) {
  if (!game || !(game.welcomeMessage || game.guestWelcomeMessage) || !game.organizerId || game.organizerId === newPlayerId) {
    return;
  }
  try {
    // Members get the regular message, guests of a members-priority group their own.
    const insider = game.membersOnlyPriority ? await isGameInsider(prisma, game, newPlayerId) : true;
    const welcomeText = pickWelcomeMessage(game, insider);
    if (!welcomeText) return;

    // 1. Get or create private chat room between organizer and new player
    let chatRoom = await prisma.chatRoom.findFirst({
      where: {
        type: 'PRIVATE',
        AND: [
          { participants: { some: { userId: game.organizerId } } },
          { participants: { some: { userId: newPlayerId } } }
        ]
      }
    });

    if (!chatRoom) {
      chatRoom = await prisma.chatRoom.create({
        data: {
          type: 'PRIVATE',
          participants: {
            create: [
              { userId: game.organizerId },
              { userId: newPlayerId }
            ]
          }
        }
      });
    }

    // 2. Insert the message
    await prisma.message.create({
      data: {
        chatRoomId: chatRoom.id,
        text: welcomeText,
        userId: game.organizerId
      }
    });
  } catch (error) {
    console.error('Failed to send auto-welcome message:', error);
  }
}

const { prisma } = require('../lib/prisma');
const { leaveChatMemberships } = require('../utils/socketChatRooms');
const { notificationName, publicDisplayName } = require('../utils/publicName');
const { getAgeInJerusalem } = require('../shared/ageGate');
const notificationService = new NotificationService(prisma);

function httpError(message, status, details) {
  const err = new Error(message);
  err.status = status;
  if (details) err.details = details;
  return err;
}

// True only for the Game (seriesId, start) unique constraint — another occurrence of the same
// series already occupies that slot. Other P2002s (e.g. the paired group chat) are not this.
// With the pg driver adapter, meta.target lists the columns, possibly quoted: ['"seriesId"', 'start'].
function isSeriesSlotConflict(e) {
  if (!e || e.code !== 'P2002') return false;
  const target = e.meta && e.meta.target;
  const cols = (Array.isArray(target) ? target : [target]).map((t) => String(t || '').replace(/"/g, ''));
  return cols.includes('seriesId') || cols.some((c) => c.includes('Game_seriesId_start_key'));
}

const SERIES_SLOT_CONFLICT_MESSAGE = 'כבר יש משחק של הקבוצה הזאת בשעה הזו';

function mapGameForClient(game, viewerId, { anonymous = false } = {}) {
  if (!game) return game;
  const allParts = Array.isArray(game?.participants) ? game.participants : [];
  const confirmed = allParts.filter(p => p.status === 'CONFIRMED');
  const waitlisted = allParts.filter(p => p.status === 'WAITLISTED');
  const pending = allParts.filter(p => p.status === 'PENDING');
  const viewerPart = viewerId ? allParts.find(p => p.userId === viewerId) : null;
  const viewerParticipationStatus = viewerPart?.status || null;
  const waitlistOfferPending = viewerPart ? (viewerPart.status === 'PENDING' && !!viewerPart.isWaitlistOffer) : false;
  // Exclude PENDING/REJECTED join requests from roster/capacity accounting - they aren't on the roster yet.
  const totalSignups = allParts.filter(p => p.status === 'CONFIRMED' || p.status === 'WAITLISTED' || p.status === 'NOT_SELECTED').length;
  const confirmedCount = confirmed.length;
  const waitlistCount = waitlisted.length;
  const pendingRequestCount = pending.length;
  const now = new Date();
  const lotteryAtIso = game.lotteryAt ? new Date(game.lotteryAt).toISOString() : null;
  const lotteryPending = !!game.lotteryEnabled && !game.lotteryExecutedAt && !!game.lotteryAt && now < new Date(game.lotteryAt);
  const overbooked = !!game.lotteryEnabled && !game.lotteryExecutedAt && totalSignups > game.maxPlayers;
  // Anonymous viewers never see minors on a roster (counts stay accurate); emails never show as names.
  const hiddenFromViewer = (p) => {
    if (!anonymous) return false;
    const age = getAgeInJerusalem(p.user?.birthDate);
    return age !== null && age < 18;
  };
  const hiddenUserIds = new Set(
    [...allParts, ...(game.roles || [])].filter(hiddenFromViewer).map((p) => p.userId)
  );
  const showGuestNames = !anonymous && canSeeGuestNames(game, viewerId);
  const participants = confirmed.filter(p => !hiddenFromViewer(p)).map(p => ({
    id: playerKey(p),
    name: participantName(p, showGuestNames),
    avatar: p.user?.imageUrl || null,
    teamId: p.teamId || null,
    isCaptain: !!p.isCaptain
  }));
  const waitlistParticipants = waitlisted.filter(p => !hiddenFromViewer(p)).map(p => ({
    id: playerKey(p),
    name: participantName(p, showGuestNames),
    avatar: p.user?.imageUrl || null,
    isCaptain: !!p.isCaptain
  }));
  const managers = (game.roles || [])
    .filter(r => r.role !== 'ORGANIZER' && !hiddenFromViewer(r))
    .map(r => ({
      id: r.userId,
      name: publicDisplayName(r.user?.name),
      avatar: r.user?.imageUrl || null,
      role: r.role
    }));
  // Organizer is also a drafting manager — include for client-side bench filters.
  const draftingManagerIds = new Set([
    game.organizerId,
    ...participants.filter(p => p.isCaptain).map((p) => p.id),
  ].filter(Boolean).map(String));
  const teams = (game?.teams ? game.teams : []).map(t => {
    const playerIds = allParts
      .filter(p => p && p.teamId === t.id && !hiddenFromViewer(p))
      .map(p => playerKey(p))
      .filter(Boolean);
    // Display safety: if a team has a managerId, ensure they appear on the roster
    // even if a stale participation row has not been healed yet.
    const managerHidden = !!t.managerId && hiddenUserIds.has(t.managerId);
    if (t.managerId && !managerHidden && !playerIds.includes(t.managerId)) {
      playerIds.unshift(t.managerId);
    }
    return {
      id: t.id,
      name: t.name,
      color: t.color,
      managerId: managerHidden ? null : (t.managerId || null),
      playerIds: playerIds || []
    };
  });
  const pickTurnOrder = Array.isArray(game.pickTurnOrder)
    ? game.pickTurnOrder.map(String)
    : (typeof game.pickTurnOrder === 'string'
      ? (() => { try { const p = JSON.parse(game.pickTurnOrder); return Array.isArray(p) ? p.map(String) : []; } catch { return []; } })()
      : []);
  return {
    id: game.id,
    title: game.title || null,
    seriesId: game.seriesId || null,
    fieldId: game.fieldId,
    fieldName: game.field?.name || '',
    fieldLocation: game.field?.location || '',
    fieldImage: game.field?.image || null,
    imageUrl: game.imageUrl || null,
    ...(game.series ? { seriesImageUrl: game.series.imageUrl || null } : {}),
    isFriendsOnly: !!game.isFriendsOnly,
    friendsOnlyUntil: game.friendsOnlyUntil ? new Date(game.friendsOnlyUntil).toISOString() : null,
    friendsOnlyLinkPolicy: game.friendsOnlyLinkPolicy || 'REQUEST_TO_JOIN',
    joinPolicy: game.joinPolicy || 'INSTANT',
    pendingRequestCount,
    viewerParticipationStatus,
    waitlistOfferPending,
    lotteryEnabled: !!game.lotteryEnabled,
    lotteryAt: lotteryAtIso,
    // Signed-in clients need an explicit null to tell "draw has not run" from a payload that
    // omitted the field. That is the 'ההגרלה מתבצעת' state. Signed-out responses leave it off.
    ...(viewerId ? {
      lotteryExecutedAt: game.lotteryExecutedAt ? new Date(game.lotteryExecutedAt).toISOString() : null,
    } : {}),
    organizerInLottery: !!game.organizerInLottery,
    fieldLat: typeof game.field?.lat === 'number' ? game.field.lat : null,
    fieldLng: typeof game.field?.lng === 'number' ? game.field.lng : null,
    customLat: typeof game.customLat === 'number' ? game.customLat : null,
    customLng: typeof game.customLng === 'number' ? game.customLng : null,
    customLocation: game.customLocation || null,
    // The field's optional parking pin. Not sent for a game played at a custom location, where
    // the field row is not the real venue.
    ...fieldParkingForGame(game),
    start: game.start.toISOString(),
    date: formatJerusalemDate(game.start),
    time: formatJerusalemTime(game.start),
    duration: game.duration,
    maxPlayers: game.maxPlayers,
    teamSize: game.teamSize || null,
    price: game.price || null,
    currentPlayers: confirmedCount,
    totalSignups,
    confirmedCount,
    waitlistCount,
    lotteryPending,
    overbooked,
    description: game.description || '',
    isOpenToJoin: game.isOpenToJoin,
    participants: participants || [],
    waitlistParticipants: waitlistParticipants || [],
    organizerId: game.organizerId,
    managers: managers || [],
    draftingManagerIds: [...draftingManagerIds],
    teams: teams || [],
    sport: game.sport,
    city: game.field?.city || null,
    registrationOpensAt: game.registrationOpensAt ? new Date(game.registrationOpensAt).toISOString() : null,
    chatRoomId: game.id,
    status: game.status,
    pickDrawAt: game.pickDrawAt ? new Date(game.pickDrawAt).toISOString() : null,
    pickDrawExecutedAt: game.pickDrawExecutedAt ? new Date(game.pickDrawExecutedAt).toISOString() : null,
    pickingStartsAt: game.pickingStartsAt ? new Date(game.pickingStartsAt).toISOString() : null,
    pickingOpenedAt: game.pickingOpenedAt ? new Date(game.pickingOpenedAt).toISOString() : null,
    pickSessionStatus: game.pickSessionStatus || 'IDLE',
    pickTurnOrder,
    pickCurrentTurnIndex: game.pickCurrentTurnIndex || 0,
    welcomeMessage: game.welcomeMessage || null,
    membersOnlyPriority: !!game.membersOnlyPriority,
    guestRegistrationOpensAt: game.guestRegistrationOpensAt ? new Date(game.guestRegistrationOpensAt).toISOString() : null,
    guestDescription: game.guestDescription || null,
    guestPrice: game.guestPrice ?? null,
    // Private chat text for joining guests: only the people who edit the game need it.
    guestWelcomeMessage: (viewerId && (game.organizerId === viewerId || (game.roles || []).some((r) => r.userId === viewerId)))
      ? (game.guestWelcomeMessage || null)
      : null,
    managerPickChatId: game.managerPickChatId || null,
  };
}

function fieldParkingForGame(game) {
  const f = game.field;
  const atCustomLocation = typeof game.customLat === 'number' || !!game.customLocation;
  const hasPin = !atCustomLocation && typeof f?.parkingLat === 'number' && typeof f?.parkingLng === 'number';
  return {
    fieldParkingLat: hasPin ? f.parkingLat : null,
    fieldParkingLng: hasPin ? f.parkingLng : null,
    // The note stands on its own -- a field can describe its parking without a pin.
    fieldParkingNote: atCustomLocation ? null : (f?.parkingNote || null),
  };
}

// Fields a signed-out viewer may see on a public game. An allow-list, so a field added to
// mapGameForClient later stays hidden from guests until someone adds it here on purpose.
const GUEST_GAME_FIELDS = [
  'id', 'title', 'seriesId', 'fieldId', 'fieldName', 'fieldLocation', 'fieldImage', 'imageUrl',
  'seriesImageUrl', 'joinPolicy', 'lotteryEnabled', 'lotteryAt', 'lotteryPending', 'overbooked',
  'fieldLat', 'fieldLng', 'customLat', 'customLng', 'customLocation',
  'fieldParkingLat', 'fieldParkingLng', 'fieldParkingNote', 'start', 'date', 'time',
  'duration', 'maxPlayers', 'teamSize', 'price', 'currentPlayers', 'totalSignups', 'confirmedCount',
  'waitlistCount', 'description', 'isOpenToJoin', 'organizerId', 'sport', 'city',
  'registrationOpensAt', 'status', 'membersOnlyPriority', 'guestRegistrationOpensAt',
  'guestDescription', 'guestPrice',
];

/** Signed-out view of a public game: no contact data, chat ids, roles, teams or join internals. */
function toGuestGameView(dto) {
  const view = {};
  for (const key of GUEST_GAME_FIELDS) {
    if (dto[key] !== undefined) view[key] = dto[key];
  }
  // Adult confirmed players only (mapGameForClient already drops minors for anonymous viewers).
  view.participants = (dto.participants || []).map((p) => ({ id: p.id, name: p.name, avatar: p.avatar }));
  return view;
}

/** Slim Prisma select for map + list search — avoids nested user joins. */
const SEARCH_GAME_SELECT = {
  id: true,
  title: true,
  sport: true,
  start: true,
  duration: true,
  maxPlayers: true,
  seriesId: true,
  fieldId: true,
  imageUrl: true,
  series: { select: { imageUrl: true } },
  customLat: true,
  customLng: true,
  customLocation: true,
  price: true,
  teamSize: true,
  registrationOpensAt: true,
  joinPolicy: true,
  organizerId: true,
  status: true,
  isOpenToJoin: true,
  isFriendsOnly: true,
  friendsOnlyUntil: true,
  friendsOnlyLinkPolicy: true,
  field: {
    select: {
      id: true,
      name: true,
      location: true,
      city: true,
      lat: true,
      lng: true,
      image: true,
    },
  },
  participants: {
    select: { id: true, userId: true, status: true, isWaitlistOffer: true },
  },
};

function mapGameForSearchClient(game, viewerId) {
  const confirmedCount = (game.participants || []).filter((p) => p.status === 'CONFIRMED').length;
  
  let viewerParticipationStatus = null;
  if (viewerId) {
    const viewerPart = (game.participants || []).find((p) => p.userId === viewerId);
    if (viewerPart) {
      viewerParticipationStatus = viewerPart.status;
    }
  }

  return {
    id: game.id,
    title: game.title || null,
    seriesId: game.seriesId || null,
    fieldId: game.fieldId,
    fieldName: game.field?.name || '',
    fieldLocation: game.field?.location || '',
    fieldImage: game.field?.image || null,
    imageUrl: game.imageUrl || null,
    ...(game.series ? { seriesImageUrl: game.series.imageUrl || null } : {}),
    fieldLat: typeof game.field?.lat === 'number' ? game.field.lat : null,
    fieldLng: typeof game.field?.lng === 'number' ? game.field.lng : null,
    customLat: typeof game.customLat === 'number' ? game.customLat : null,
    customLng: typeof game.customLng === 'number' ? game.customLng : null,
    customLocation: game.customLocation || null,
    start: game.start.toISOString(),
    date: formatJerusalemDate(game.start),
    time: formatJerusalemTime(game.start),
    duration: game.duration,
    maxPlayers: game.maxPlayers,
    currentPlayers: confirmedCount,
    sport: game.sport,
    city: game.field?.city || null,
    price: game.price,
    teamSize: game.teamSize,
    registrationOpensAt: game.registrationOpensAt ? game.registrationOpensAt.toISOString() : null,
    joinPolicy: game.joinPolicy,
    organizerId: game.organizerId || null,
    status: game.status || null,
    isOpenToJoin: game.isOpenToJoin,
    isFriendsOnly: !!game.isFriendsOnly,
    viewerParticipationStatus,
    // Logged-out callers must not receive participant user ids. Counts stay on
    // currentPlayers; field lat/lng (below and on `field`) stay public.
    participants: viewerId
      ? (game.participants || [])
        .filter((p) => p.status === 'CONFIRMED')
        .map((p) => ({ id: playerKey(p) }))
      : [],
    field: game.field
      ? {
          id: game.field.id,
          name: game.field.name,
          location: game.field.location,
          city: game.field.city,
          lat: game.field.lat,
          lng: game.field.lng,
        }
      : undefined,
  };
}

// Ceiling for one list response. Lists are ordered by start, so what is cut off is the far future.
const MAX_LIST_GAMES = 500;

/**
 * List/feed queries: Game + Field + Participation only (no nested User).
 * Prisma still issues ~3 SQL statements; that is the minimum without raw SQL.
 */
async function fetchMappedListGames(where, viewerId, { orderBy = { start: 'asc' }, take = MAX_LIST_GAMES, dedupe = true } = {}) {
  const games = await prisma.game.findMany({
    where: { AND: [where, { status: { not: 'CANCELLED' } }] },
    select: SEARCH_GAME_SELECT,
    orderBy,
    take,
  });
  const list = dedupe ? deduplicateSeriesGames(games) : games;
  return mapListForViewer(list, viewerId);
}

/**
 * Maps list rows and blanks the address / coordinates / roster of friends-only games the viewer
 * only knows through a pending or rejected join request (same rule as the detail endpoint:
 * outsiders see the card, not who plays or where exactly). Friends, group members, role
 * holders and organizers keep the full row.
 */
async function mapListForViewer(list, viewerId) {
  const dtos = list.map((g) => mapGameForSearchClient(g, viewerId));
  if (!viewerId) return dtos;

  const suspects = list.filter((g) => {
    if (!isGameFriendsOnlyNow(g) || g.organizerId === viewerId || g.friendsOnlyLinkPolicy === 'BLOCKED') return false;
    const mine = (g.participants || []).find((p) => p.userId === viewerId);
    return !!mine && (mine.status === 'REJECTED' || (mine.status === 'PENDING' && !mine.isWaitlistOffer));
  });
  if (!suspects.length) return dtos;

  const organizerIds = [...new Set(suspects.map((g) => g.organizerId).filter(Boolean))];
  const seriesIds = [...new Set(suspects.map((g) => g.seriesId).filter(Boolean))];
  const [friendRows, memberRows, roleRows] = await Promise.all([
    prisma.friendship.findMany({
      where: { OR: [
        { userAId: viewerId, userBId: { in: organizerIds } },
        { userBId: viewerId, userAId: { in: organizerIds } },
      ] },
      select: { userAId: true, userBId: true },
    }),
    seriesIds.length
      ? prisma.seriesParticipant.findMany({ where: { userId: viewerId, seriesId: { in: seriesIds } }, select: { seriesId: true } })
      : [],
    prisma.gameRole.findMany({ where: { userId: viewerId, gameId: { in: suspects.map((g) => g.id) } }, select: { gameId: true } }),
  ]);
  const friendOrganizers = new Set(friendRows.map((f) => (f.userAId === viewerId ? f.userBId : f.userAId)));
  const memberSeries = new Set(memberRows.map((m) => m.seriesId));
  const roleGames = new Set(roleRows.map((r) => r.gameId));
  const outsiderIds = new Set(
    suspects
      .filter((g) => !friendOrganizers.has(g.organizerId) && !(g.seriesId && memberSeries.has(g.seriesId)) && !roleGames.has(g.id))
      .map((g) => g.id)
  );
  if (!outsiderIds.size) return dtos;

  return dtos.map((d) => {
    if (!outsiderIds.has(d.id)) return d;
    return {
      ...d,
      fieldLocation: '',
      fieldLat: null,
      fieldLng: null,
      customLat: null,
      customLng: null,
      customLocation: null,
      participants: [],
      field: d.field ? { ...d.field, location: '', lat: null, lng: null } : d.field,
    };
  });
}

// Deduplicate games by seriesId, keeping the first occurrence (nearest upcoming)
function deduplicateSeriesGames(games) {
  const seenSeries = new Set();
  return games.filter(g => {
    if (!g.seriesId) return true;
    if (seenSeries.has(g.seriesId)) return false;
    seenSeries.add(g.seriesId);
    return true;
  });
}

function buildVisibilityWhere(viewerId) {
  if (!viewerId) {
    return {
      OR: [
        { isFriendsOnly: false },
        { friendsOnlyUntil: { lte: new Date() } }
      ]
    };
  }
  return {
    OR: [
      { isFriendsOnly: false },
      { friendsOnlyUntil: { lte: new Date() } },
      { organizerId: viewerId },
      { participants: { some: { userId: viewerId } } },
      organizerIsFriendWhere(viewerId),
    ],
  };
}

const ROLE_LEVEL = { NONE: 0, MODERATOR: 1, CAPTAIN: 0.5, MANAGER: 2, ORGANIZER: 3 };
function roleToLevel(role) {
  return ROLE_LEVEL[String(role || 'NONE').toUpperCase()] ?? 0;
}
async function getRoleLevel(gameId, userId) {
  if (!userId) return ROLE_LEVEL.NONE;
  const game = await prisma.game.findUnique({ where: { id: gameId }, select: { organizerId: true } });
  if (!game) return ROLE_LEVEL.NONE;
  if (game.organizerId === userId) return ROLE_LEVEL.ORGANIZER;
  const r = await prisma.gameRole.findFirst({ where: { gameId, userId } });
  return roleToLevel(r?.role);
}
async function canManageGame(gameId, userId) {
  const level = await getRoleLevel(gameId, userId);
  return level >= ROLE_LEVEL.MODERATOR;
}

function notifyWaitlistOffer(gameId, firstWaitlist, io) {
    try {
      const c = notifCopy.gameWaitlistOffer();
      notificationService.sendNotification(
        firstWaitlist.userId,
        'GAME_WAITLIST_OFFER',
        c.title,
        c.body,
        { gameId, userId: firstWaitlist.userId, link: `/game/${gameId}`, ...notifCopy.enData(c) },
        io
      ).catch(err => console.error('[NOTIFICATIONS] Failed to send waitlist offer notification', gameId, err));
    } catch (err) {
      console.error('[NOTIFICATIONS] Fatal validation exception in sendNotification call', gameId, err);
    }

}

async function offerSpotToNextWaitlistUser(gameId, io) {
  const firstWaitlist = await prisma.participation.findFirst({
    where: { gameId, status: 'WAITLISTED' },
    orderBy: { createdAt: 'asc' }
  });
  if (firstWaitlist) {
    await prisma.participation.update({
      where: { id: firstWaitlist.id },
      data: { status: 'PENDING', isWaitlistOffer: true }
    });

    notifyWaitlistOffer(gameId, firstWaitlist, io);

    const updated = await prisma.game.findUnique({
      where: { id: gameId },
      include: { field: true, participants: { include: { user: true, guest: guestNameInclude } }, roles: { include: { user: true } } }
    });
    broadcastGameUpdate(io, gameId, updated).catch(err => console.error('[SOCKET] Failed to broadcast game update', gameId, err));
  }
}

function notifyOrganizerOfInstantJoin(game, joiningUser, io) {
  if (game.organizerId === joiningUser.id) return;
  notificationName(prisma, joiningUser, null).then((name) => {
    const c = notifCopy.gameJoinedOrganizer({ name });
    return notificationService.sendNotification(
      game.organizerId,
      'GAME_JOIN_REQUEST',
      c.title,
      c.body,
      { gameId: game.id, userId: joiningUser.id, actorId: joiningUser.id, link: `/game/${game.id}`, ...notifCopy.enData(c) },
      io
    );
  }).catch(err => console.error('[NOTIFICATIONS] Failed to notify organizer of join', game.id, err));
  notifyFriendsOfJoin(game, joiningUser, io)
    .catch(err => console.error('[NOTIFICATIONS] Failed to notify friends of join', game.id, err));
}

function getFriendIds(userId) {
  return getFriendIdsFor(prisma, userId);
}

/** Visible to non-friends of the organizer right now (mirrors buildVisibilityWhere). */
function isPubliclyVisible(game) {
  return !game.isFriendsOnly || (!!game.friendsOnlyUntil && new Date(game.friendsOnlyUntil) <= new Date());
}

/**
 * FRIEND_JOINED_GAME to the joiner's friends (opt-in category, off by default). Skips the
 * organizer (already told) and people already on the roster. For a friends-only game, only
 * friends who can actually see it (friends of the organizer) are told.
 */
async function notifyFriendsOfJoin(game, joiningUser, io) {
  // The category is opt-in (off by default), so start from the few friends who turned it on:
  // one indexed query per join instead of loading the whole friend list for nothing.
  const optedIn = await prisma.userNotificationSettings.findMany({
    where: {
      OR: [{ friendJoinsInApp: true }, { friendJoinsPush: true }],
      user: {
        OR: [
          { friendshipsA: { some: { userBId: joiningUser.id } } },
          { friendshipsB: { some: { userAId: joiningUser.id } } },
        ],
      },
    },
    select: { userId: true },
  });
  let friendIds = optedIn.map(r => r.userId);
  if (friendIds.length === 0) return;

  const [participants, organizerFriends] = await Promise.all([
    prisma.participation.findMany({ where: { gameId: game.id, userId: { in: friendIds } }, select: { userId: true } }),
    isPubliclyVisible(game) ? Promise.resolve(null) : getFriendIds(game.organizerId),
  ]);
  const onRoster = new Set(participants.map(p => p.userId));
  const canSee = organizerFriends ? new Set([...organizerFriends, game.organizerId]) : null;
  friendIds = friendIds.filter(id => id !== game.organizerId && !onRoster.has(id) && (!canSee || canSee.has(id)));
  if (friendIds.length === 0) return;

  const full = game.field ? game : await prisma.game.findUnique({ where: { id: game.id }, include: { field: true } });
  const name = await notificationName(prisma, joiningUser, null);
  const c = notifCopy.friendJoinedGame({ name, game: full || game });
  await notificationService.sendNotificationToMany(
    friendIds,
    'FRIEND_JOINED_GAME',
    c.title,
    c.body,
    { gameId: game.id, actorId: joiningUser.id, sport: game.sport, link: `/game/${game.id}`, ...notifCopy.enData(c) },
    io
  );
}

/**
 * Users who should hear about a new public game in their city: profile city matches (unless
 * they picked explicit cities) or the city is in their explicit list, and the sport passes
 * their sport filter. Users without a settings row get the defaults (profile city, all sports).
 */
async function findCityGameRecipients(game, excludeIds) {
  const city = game.field?.city;
  if (!city) return [];
  const cityKeys = cityMatchKeys(city);
  const sportOk = { OR: [{ cityGamesSports: { isEmpty: true } }, { cityGamesSports: { has: game.sport } }] };
  const users = await prisma.user.findMany({
    where: {
      id: { notIn: excludeIds },
      OR: [
        {
          AND: [
            prismaFieldCityFilter(city),
            {
              OR: [
                { notificationSettings: { is: null } },
                { notificationSettings: { is: { cityGamesCities: { isEmpty: true }, ...sportOk } } },
              ],
            },
          ],
        },
        { notificationSettings: { is: { cityGamesCities: { hasSome: cityKeys }, ...sportOk } } },
      ],
    },
    select: { id: true },
  });
  return users.map(u => u.id);
}

const MAX_CITY_ANNOUNCEMENTS_PER_DAY = 10;

/**
 * City announcements an organizer has caused in the last 24h, this one included. A new group is one
 * announcement however many dates it has. Friends-only games and the weekly job's extra dates for
 * an existing group are never announced, so they do not count.
 */
async function countRecentAnnouncements(organizerId) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const base = { organizerId, createdAt: { gte: since }, OR: [{ isFriendsOnly: false }, { friendsOnlyUntil: { lte: new Date() } }] };
  const [single, groups] = await Promise.all([
    prisma.game.count({ where: { ...base, seriesId: null } }),
    prisma.game.groupBy({ by: ['seriesId'], where: { ...base, series: { is: { createdAt: { gte: since } } } } }),
  ]);
  return single + groups.length;
}

/**
 * Fire-and-forget fan-out after a game is created: friends of the creator get FRIEND_NEW_GAME;
 * if the game is public, everyone else in the city (per their filters) gets NEW_GAME_IN_CITY.
 * Each recipient's category switches and mutes are enforced in NotificationService.
 */
async function notifyNetworkOfNewGame(game, creatorUser, io, { excludeIds = [], includeCity = true } = {}) {
  const [friendIds, resolvedName] = await Promise.all([
    getFriendIds(creatorUser.id),
    notificationName(prisma, creatorUser, null),
  ]);
  const exclude = new Set([creatorUser.id, ...excludeIds]);
  const baseData = { gameId: game.id, actorId: creatorUser.id, sport: game.sport, link: `/game/${game.id}` };

  const friendRecipients = friendIds.filter(id => !exclude.has(id));
  if (friendRecipients.length) {
    const c = notifCopy.friendNewGame({ name: resolvedName, game });
    await notificationService.sendNotificationToMany(
      friendRecipients,
      'FRIEND_NEW_GAME',
      c.title,
      c.body,
      { ...baseData, ...notifCopy.enData(c) },
      io
    );
  }

  // Friends-only games are never announced to the city (privacy). A game whose friends-only
  // window is still open isn't re-announced when it expires — out of scope for now.
  if (!includeCity || !game.field?.city || !isPubliclyVisible(game)) return;
  // One account must not be able to flood a city, through any entry point (REST or MCP).
  if (await countRecentAnnouncements(creatorUser.id) > MAX_CITY_ANNOUNCEMENTS_PER_DAY) return;
  const cityRecipients = await findCityGameRecipients(game, [...exclude, ...friendIds]);
  if (cityRecipients.length) {
    const c = notifCopy.newGameInCity({ name: resolvedName, game });
    await notificationService.sendNotificationToMany(
      cityRecipients,
      'NEW_GAME_IN_CITY',
      c.title,
      c.body,
      { ...baseData, city: game.field.city, ...notifCopy.enData(c) },
      io
    );
  }
}
function notifyOrganizerOfPendingRequest(game, requestingUser, io) {
  notificationName(prisma, requestingUser, null).then((name) => {
    const c = notifCopy.gameJoinRequestOrganizer({ name });
    return notificationService.sendNotification(
      game.organizerId,
      'GAME_JOIN_REQUEST',
      c.title,
      c.body,
      { gameId: game.id, userId: requestingUser.id, actorId: requestingUser.id, link: `/game/${game.id}`, ...notifCopy.enData(c) },
      io
    );
  }).catch(err => console.error('[NOTIFICATIONS] Failed to notify organizer of pending request', game.id, err));
}

function notifyOrganizerOfWaitlistJoin(game, joiningUser, io) {
  if (game.organizerId === joiningUser.id) return;
  notificationName(prisma, joiningUser, null).then((name) => {
    const c = notifCopy.gameWaitlistJoinOrganizer({ name });
    return notificationService.sendNotification(
      game.organizerId,
      'GAME_JOIN_REQUEST',
      c.title,
      c.body,
      { gameId: game.id, userId: joiningUser.id, actorId: joiningUser.id, link: `/game/${game.id}`, waitlisted: true, ...notifCopy.enData(c) },
      io
    );
  }).catch(err => console.error('[NOTIFICATIONS] Failed to notify organizer of waitlist join', game.id, err));
}

async function broadcastGameUpdate(io, gameId, preFetchedGame) {
  if (!io || !gameId) return;
  const game = preFetchedGame || await prisma.game.findUnique({
    where: { id: gameId },
    include: {
      field: true,
      participants: { include: { user: true, guest: guestNameInclude } },
      roles: { include: { user: true } },
      teams: true,
    }
  });
  if (!game) return;

  const recipients = new Set([game.organizerId]);
  (game.participants || []).forEach(p => p.userId && recipients.add(p.userId));
  (game.roles || []).forEach(r => recipients.add(r.userId));

  // Friends-only: a pending/rejected outsider on the roster must keep seeing the game as
  // approval-gated (same per-viewer view getGameById returns), or the live update flips their
  // join button back to an instant join. Only those few rows need an access check.
  const accessByUser = new Map();
  if (isGameFriendsOnlyNow(game)) {
    const outsiders = (game.participants || [])
      .filter(p => ['PENDING', 'REJECTED'].includes(p.status) && p.userId !== game.organizerId)
      .map(p => p.userId);
    await Promise.all(outsiders.map(async (uid) => {
      accessByUser.set(uid, await getGameAccess(prisma, game, uid));
    }));
  }

  recipients.forEach(uid => {
    const dto = mapGameForClient(game, uid);
    if (accessByUser.has(uid)) applyViewerAccess(dto, accessByUser.get(uid));
    io.to(`user_${uid}`).emit('game:updated', dto);
  });
}

function notifyRequesterOfDecision(game, requesterId, approved, io, { enteredLottery = false } = {}) {
  const c = notifCopy.gameJoinDecision({ approved, enteredLottery });
  notificationService.sendNotification(
    requesterId,
    approved ? 'GAME_JOIN_APPROVED' : 'GAME_JOIN_REJECTED',
    c.title,
    c.body,
    { gameId: game.id, link: `/game/${game.id}`, ...notifCopy.enData(c) },
    io
  ).catch(err => console.error('[NOTIFICATIONS] Failed to notify requester of decision', game.id, err));
}

const GAME_CREATE_INCLUDE = {
  field: true,
  series: { select: { imageUrl: true } },
  participants: { include: { user: true, guest: guestNameInclude } },
  roles: { include: { user: true } },
  teams: true,
};

/**
 * Pair a group ChatRoom whose id equals the game id. Idempotent on P2002.
 * `db` may be a PrismaClient or a transaction client.
 */
async function createGroupChatForGame(db, gameId, userIds) {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean).map(String))];
  if (!gameId) return;
  try {
    await db.chatRoom.create({
      data: {
        id: String(gameId),
        type: 'GROUP',
        participants: uniqueIds.length
          ? { create: uniqueIds.map((userId) => ({ userId })) }
          : undefined,
      },
    });
  } catch (e) {
    if (e && e.code !== 'P2002') throw e;
  }
}

/** Builds the participants-create array for a single game occurrence, respecting capacity. */
function buildOccurrenceParticipants({ organizerId, organizerInLottery, maxPlayers, invitedUserIds, subscriberIds }) {
  const participantsCreate = [{
    userId: organizerId,
    status: organizerInLottery ? 'WAITLISTED' : 'CONFIRMED',
  }];
  const alreadyConfirmed = organizerInLottery ? 0 : 1;
  let remainingSlots = Math.max(0, Number(maxPlayers) - alreadyConfirmed);

  for (const uid of invitedUserIds || []) {
    if (uid === organizerId) continue;
    if (remainingSlots > 0) {
      participantsCreate.push({ userId: uid, status: 'CONFIRMED' });
      remainingSlots -= 1;
    } else {
      participantsCreate.push({ userId: uid, status: 'WAITLISTED' });
    }
  }

  // Subscribers are no longer automatically added to games.
  // They will receive a notification instead.

  return participantsCreate;
}

/**
 * Creates a game (single instance, or a WEEKLY/CUSTOM recurring series) plus its ChatRoom,
 * and triggers the relevant background notifications. Mirrors the previous inline logic that
 * lived in `POST /api/games`. Throws an Error with a `.status` (and optional `.details`) on
 * validation/lookup failures so the route layer can translate it into an HTTP response.
 */
async function createGame(payload, creatorUser, io, initialRoster = []) {
  const {
    fieldId: rawFieldId,
    newField: rawNewField,
    date,
    time: rawTime,
    start: payloadStart,
    duration: rawDuration,
    maxPlayers: rawMaxPlayers,
    isOpenToJoin,
    isFriendsOnly,
    friendsOnlyLinkPolicy,
    lotteryEnabled,
    lotteryAt,
    organizerInLottery,
    description: rawDescription,
    welcomeMessage: rawWelcomeMessage,
    recurrence,
    customLng,
    customLocation,
    sport,
    registrationOpensAt,
    title: rawTitle,
    friendsOnlyUntil,
    teamSize,
    price: rawPrice,
    customLat,
    joinPolicy,
    invitedParticipantIds,
    pickDrawAt,
    pickingStartsAt,
    seriesId,
    membersOnlyPriority: rawMembersOnly,
    guestRegistrationOpenHours: rawGuestHours,
    guestRegistrationOpensAt: rawGuestOpensAt,
    guestWelcomeMessage: rawGuestWelcome,
    guestDescription: rawGuestDescription,
    guestPrice: rawGuestPrice,
  } = payload || {};

  // Sanitize free-text fields once, up front -- everything below keeps using the plain
  // `title` / `description` / `welcomeMessage` names, but they now carry HTML-stripped,
  // length-capped values.
  const title = sanitizeFreeText(rawTitle, TITLE_MAX_LENGTH);
  const description = sanitizeFreeText(rawDescription, DESCRIPTION_MAX_LENGTH);
  const welcomeMessage = sanitizeFreeText(rawWelcomeMessage, DESCRIPTION_MAX_LENGTH);

  // When the caller attaches this game to an existing series, only the series organizer,
  // a series MANAGER, or an admin may prefill/attach to it.
  let series = null;
  if (seriesId) {
    series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) throw httpError('Series not found', 404);
    const isAdmin = !!creatorUser?.isAdmin;
    let isManager = false;
    if (series.organizerId !== creatorUser.id && !isAdmin) {
      const seriesParticipant = await prisma.seriesParticipant.findUnique({
        where: { seriesId_userId: { seriesId, userId: creatorUser.id } }
      });
      isManager = seriesParticipant?.role === 'MANAGER';
    }
    if (series.organizerId !== creatorUser.id && !isAdmin && !isManager) {
      throw httpError('Not allowed', 403);
    }
  }

  const latNum = typeof customLat === 'undefined' ? NaN : parseFloat(String(customLat));
  const lngNum = typeof customLng === 'undefined' ? NaN : parseFloat(String(customLng));

  // Series defaults apply only to fields the caller left unset, so an explicit field/date/time
  // choice on this game always wins over the series' stored defaults.
  const hasFieldOverride = !!rawFieldId || !!rawNewField || (Number.isFinite(latNum) && Number.isFinite(lngNum));
  let fieldId = rawFieldId;
  let newField = rawNewField;
  if (!hasFieldOverride && series) {
    if (series.fieldId) {
      fieldId = series.fieldId;
    } else if (series.fieldName || series.fieldLocation) {
      newField = { name: series.fieldName, location: series.fieldLocation };
    }
  }
  const time = (!rawTime && !payloadStart && series) ? series.time : rawTime;
  const duration = (typeof rawDuration === 'undefined' || rawDuration === null || rawDuration === '')
    ? (series ? series.duration : rawDuration)
    : rawDuration;
  const maxPlayers = (typeof rawMaxPlayers === 'undefined' || rawMaxPlayers === null || rawMaxPlayers === '')
    ? (series ? series.maxPlayers : rawMaxPlayers)
    : rawMaxPlayers;
  const price = (typeof rawPrice === 'undefined' || rawPrice === null || rawPrice === '')
    ? (series ? series.price : rawPrice)
    : rawPrice;
  const effectiveSport = (!sport && series) ? series.sport : (sport || 'SOCCER');
  const effectiveIsOpenToJoin = typeof isOpenToJoin === 'undefined'
    ? (series ? series.isOpenToJoin : true)
    : (isOpenToJoin !== false);
  const effectiveIsFriendsOnly = typeof isFriendsOnly === 'undefined'
    ? (series ? series.isFriendsOnly : false)
    : !!isFriendsOnly;
  const effectiveLinkPolicy = normalizeLinkPolicy(friendsOnlyLinkPolicy)
    || (series ? series.friendsOnlyLinkPolicy : null)
    || 'REQUEST_TO_JOIN';
  const effectiveLotteryEnabled = typeof lotteryEnabled === 'undefined'
    ? (series ? series.lotteryEnabled : false)
    : !!lotteryEnabled;
  const effectiveOrganizerInLottery = typeof organizerInLottery === 'undefined'
    ? (series ? series.organizerInLottery : false)
    : !!organizerInLottery;
  const effectiveJoinPolicy = typeof joinPolicy === 'undefined'
    ? (series ? series.joinPolicy : 'INSTANT')
    : (joinPolicy === 'REQUIRES_APPROVAL' ? 'REQUIRES_APPROVAL' : 'INSTANT');
  const effectiveTeamSize = (typeof teamSize === 'undefined' || teamSize === null || teamSize === '')
    ? (series ? series.teamSize : null)
    : parseInt(teamSize);
  const effectiveWelcomeMessage = rawWelcomeMessage && String(rawWelcomeMessage).trim()
    ? welcomeMessage
    : (series ? sanitizeFreeText(series.welcomeMessage, DESCRIPTION_MAX_LENGTH) : welcomeMessage);

  // Members vs guests: payload values win, else a game attached to a group inherits the group's.
  const pickGuest = (payloadValue, seriesValue) => (typeof payloadValue === 'undefined' ? seriesValue : payloadValue);
  const guestCfg = {
    membersOnlyPriority: !!pickGuest(rawMembersOnly, series?.membersOnlyPriority),
    guestRegistrationOpenHours: (() => {
      const v = pickGuest(rawGuestHours, series?.guestRegistrationOpenHours);
      return v === null || v === undefined || v === '' ? null : Number(v);
    })(),
    guestWelcomeMessage: sanitizeFreeText(pickGuest(rawGuestWelcome, series?.guestWelcomeMessage), DESCRIPTION_MAX_LENGTH) || null,
    guestDescription: sanitizeFreeText(pickGuest(rawGuestDescription, series?.guestDescription), DESCRIPTION_MAX_LENGTH) || null,
    guestPrice: (() => {
      const v = pickGuest(rawGuestPrice, series?.guestPrice);
      return v === null || v === undefined || v === '' ? null : Number(v);
    })(),
  };
  if (guestCfg.guestRegistrationOpenHours !== null && !isValidGuestOpenHours(guestCfg.guestRegistrationOpenHours)) {
    throw httpError('guestRegistrationOpenHours must be a non-negative number', 400);
  }
  if (guestCfg.guestPrice !== null && !(Number.isInteger(guestCfg.guestPrice) && guestCfg.guestPrice >= 0)) {
    throw httpError('guestPrice must be a non-negative integer', 400);
  }

  const requestedInviteIds = Array.isArray(invitedParticipantIds)
    ? invitedParticipantIds.filter(id => typeof id === 'string' && id !== creatorUser.id)
    : [];
  // Never invite someone who has blocked the organizer (or whom the organizer has blocked).
  const blockedWithCreator = new Set(await getBlockedEitherWayIds(creatorUser.id));
  const invitedUserIds = requestedInviteIds.filter(id => !blockedWithCreator.has(id));
  const hasFieldId = !!fieldId;
  const hasNewFieldText = !!(newField && (String(newField.name || '').trim() || String(newField.location || '').trim()));
  const hasCoords = Number.isFinite(latNum) && Number.isFinite(lngNum);
  const hasStart = !!payloadStart;
  const hasDate = !!date;
  const hasTime = !!time;
  const hasMaxPlayers = !!maxPlayers;

  if (!(hasFieldId || hasNewFieldText || hasCoords) || (!hasStart && (!hasDate || !hasTime)) || !hasMaxPlayers) {
    console.warn('Create game validation failed', {
      bodyKeys: Object.keys(payload || {}),
      fieldId,
      hasFieldId,
      hasNewFieldText,
      hasCoords,
      latNum,
      lngNum,
      hasDate,
      hasTime,
      hasMaxPlayers,
    });
    throw httpError('Missing required fields', 400, { hasFieldId, hasNewFieldText, hasCoords, hasDate, hasTime, hasMaxPlayers });
  }

  let useFieldId = fieldId;

  // If client requested to create a new field inline or provided only coordinates,
  // create a minimal (unlisted) field to attach the game to.
  if (!useFieldId && (newField || (Number.isFinite(latNum) && Number.isFinite(lngNum)))) {
    const fallbackCoords = (Number.isFinite(latNum) && Number.isFinite(lngNum))
      ? `${latNum.toFixed(5)}, ${lngNum.toFixed(5)}`
      : '';
    const rawName = (newField?.name && String(newField.name).trim()) || (customLocation && String(customLocation).trim()) || `Custom spot ${fallbackCoords}`;
    const rawLocation = (newField?.location && String(newField.location).trim()) || (customLocation && String(customLocation).trim()) || fallbackCoords || 'Custom';
    const name = sanitizeFreeText(rawName, FIELD_NAME_MAX_LENGTH);
    const location = sanitizeFreeText(rawLocation, FIELD_LOCATION_MAX_LENGTH);
    const createdField = await prisma.field.create({
      data: {
        name,
        location,
        price: 0,
        rating: 0,
        image: 'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?w=400&h=300&fit=crop',
        // Mark as unavailable so it won't appear in public field lists; used only via game relation
        available: false,
        type: 'OPEN',
        ...(Number.isFinite(latNum) ? { lat: latNum } : {}),
        ...(Number.isFinite(lngNum) ? { lng: lngNum } : {}),
      }
    });
    useFieldId = createdField.id;
  }

  const field = await prisma.field.findUnique({ where: { id: useFieldId } });
  if (!field) throw httpError('Field not found', 404);

  await safeUpsertUserFromAuth(prisma, creatorUser);

  const start = payloadStart ? new Date(payloadStart) : parseJerusalemTimeToUTC(date, time);

  if (guestCfg.membersOnlyPriority && !Number.isNaN(start.getTime())) {
    const guestAt = guestGameData(guestCfg, start, rawGuestOpensAt).guestRegistrationOpensAt;
    if (!isGuestWindowOrderValid(registrationOpensAt, guestAt)) {
      throw httpError('Guest registration must not open before the members registration', 400, { code: 'GUEST_WINDOW_BEFORE_MEMBERS' });
    }
  }

  // Recurrence handling (flexible: WEEKLY or CUSTOM). Returns the first generated instance.
  // Each occurrence is created with a paired group ChatRoom (id === game.id) in the same transaction.
  const isRecurring = !!recurrence && (recurrence.type || recurrence.isRecurring);
  if (isRecurring) {
    const type = String(recurrence?.type || 'WEEKLY').toUpperCase();
    const weekly = type === 'WEEKLY';

    let autoOpenRegistrationHours = null;
    if (registrationOpensAt) {
      const diffMs = start.getTime() - new Date(registrationOpensAt).getTime();
      autoOpenRegistrationHours = diffMs / (1000 * 60 * 60);
    }

    const series = await prisma.gameSeries.create({
      data: {
        title,
        organizerId: creatorUser.id,
        fieldId: useFieldId || null,
        fieldName: field.name,
        fieldLocation: field.location,
        price: price ? parseInt(price) : (field.price ?? 0),
        maxPlayers: Number(maxPlayers),
        dayOfWeek: weekly ? (Number.isInteger(recurrence?.dayOfWeek) ? Number(recurrence.dayOfWeek) : getJerusalemDayHour(start).dayOfWeek) : null,
        time: String(recurrence?.time || time || formatJerusalemTime(start)),
        duration: Number(isNaN(Number(duration)) ? 1 : Number(duration)),
        isActive: true,
        type: weekly ? 'WEEKLY' : 'CUSTOM',
        sport: effectiveSport,
        // Persist the game-level settings as the group's defaults so games created later
        // through the group (and the group settings screen) start from the same values.
        isOpenToJoin: effectiveIsOpenToJoin,
        isFriendsOnly: effectiveIsFriendsOnly,
        friendsOnlyLinkPolicy: effectiveLinkPolicy,
        joinPolicy: effectiveJoinPolicy,
        lotteryEnabled: effectiveLotteryEnabled,
        organizerInLottery: effectiveOrganizerInLottery,
        teamSize: Number.isFinite(effectiveTeamSize) ? effectiveTeamSize : null,
        welcomeMessage: effectiveWelcomeMessage || null,
        membersOnlyPriority: guestCfg.membersOnlyPriority,
        guestRegistrationOpenHours: guestCfg.guestRegistrationOpenHours,
        guestWelcomeMessage: guestCfg.guestWelcomeMessage,
        guestDescription: guestCfg.guestDescription,
        guestPrice: guestCfg.guestPrice,
        autoOpenRegistrationHours
      },
    });

    await prisma.seriesParticipant.upsert({
      where: { seriesId_userId: { seriesId: series.id, userId: creatorUser.id } },
      update: { role: 'MANAGER' },
      create: { seriesId: series.id, userId: creatorUser.id, role: 'MANAGER' },
    });

    const subs = await prisma.seriesParticipant.findMany({
      where: { seriesId: series.id },
      select: { userId: true }
    });
    const subscriberIds = Array.from(new Set((subs || []).map(s => s.userId).filter(Boolean)));

    const createOps = [];
    if (weekly) {
      // Generate 4 weekly instances including the base date
      const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
      for (let i = 0; i < 4; i++) {
        const occStart = new Date(start.getTime() + i * oneWeekMs);
        const participantsCreate = buildOccurrenceParticipants({
          organizerId: creatorUser.id,
          organizerInLottery,
          maxPlayers,
          invitedUserIds,
          subscriberIds,
        });

        let instanceRegOpen = null;
        if (typeof autoOpenRegistrationHours === 'number') {
          instanceRegOpen = new Date(occStart.getTime() - autoOpenRegistrationHours * 3600000);
        }

        createOps.push({
          participantIds: participantsCreate.map((p) => p.userId),
          data: {
              title,
              fieldId: useFieldId,
              seriesId: series.id,
              start: occStart,
              duration: duration || 1,
              maxPlayers: Number(maxPlayers),
              isOpenToJoin: isOpenToJoin !== false,
              isFriendsOnly: !!isFriendsOnly,
              friendsOnlyLinkPolicy: effectiveLinkPolicy,
              joinPolicy: joinPolicy === 'REQUIRES_APPROVAL' ? 'REQUIRES_APPROVAL' : 'INSTANT',
              lotteryEnabled: !!lotteryEnabled,
              ...(lotteryEnabled && lotteryAt ? { lotteryAt: new Date(String(lotteryAt)) } : {}),
              organizerInLottery: !!organizerInLottery,
              description: description || '',
              welcomeMessage: welcomeMessage || null,
              organizerId: creatorUser.id,
              participants: { create: participantsCreate },
              roles: { create: { userId: creatorUser.id, role: 'ORGANIZER' } },
              sport: sport || 'SOCCER',
              registrationOpensAt: instanceRegOpen,
              ...guestGameData(guestCfg, occStart),
              friendsOnlyUntil: friendsOnlyUntil ? new Date(friendsOnlyUntil) : null,
              teamSize: teamSize ? parseInt(teamSize) : null,
              price: price ? parseInt(price) : null
            },
        });
      }
    } else {
      // CUSTOM: create per provided dates
      const dateStrs = Array.isArray(recurrence?.dates) ? recurrence.dates : [];
      if (!dateStrs.length) {
        throw httpError('CUSTOM recurrence requires dates[]', 400);
      }
      // The same instant twice would collide on Game (seriesId, start); create each slot once.
      const seenStarts = new Set();
      for (const ds of dateStrs) {
        const occStart = new Date(String(ds));
        if (isNaN(occStart.getTime()) || seenStarts.has(occStart.getTime())) continue;
        seenStarts.add(occStart.getTime());
        const participantsCreate = buildOccurrenceParticipants({
          organizerId: creatorUser.id,
          organizerInLottery,
          maxPlayers,
          invitedUserIds,
          subscriberIds,
        });
        createOps.push({
          participantIds: participantsCreate.map((p) => p.userId),
          data: {
              title,
              fieldId: useFieldId,
              seriesId: series.id,
              start: occStart,
              duration: duration || 1,
              maxPlayers: Number(maxPlayers),
              isOpenToJoin: isOpenToJoin !== false,
              isFriendsOnly: !!isFriendsOnly,
              friendsOnlyLinkPolicy: effectiveLinkPolicy,
              joinPolicy: joinPolicy === 'REQUIRES_APPROVAL' ? 'REQUIRES_APPROVAL' : 'INSTANT',
              lotteryEnabled: !!lotteryEnabled,
              ...(lotteryEnabled && lotteryAt ? { lotteryAt: new Date(String(lotteryAt)) } : {}),
              organizerInLottery: !!organizerInLottery,
              organizerId: creatorUser.id,
              participants: { create: participantsCreate },
              roles: { create: { userId: creatorUser.id, role: 'ORGANIZER' } },
              sport: sport || 'SOCCER',
              registrationOpensAt: registrationOpensAt ? new Date(registrationOpensAt) : null,
              ...guestGameData(guestCfg, occStart),
              friendsOnlyUntil: friendsOnlyUntil ? new Date(friendsOnlyUntil) : null,
              teamSize: teamSize ? parseInt(teamSize) : null,
              price: price ? parseInt(price) : null
            },
        });
      }
    }

    const createdGames = await prisma.$transaction(async (tx) => {
      const games = [];
      for (const occ of createOps) {
        const game = await tx.game.create({
          data: occ.data,
          include: GAME_CREATE_INCLUDE,
        });
        await createGroupChatForGame(tx, game.id, occ.participantIds);
        games.push(game);
      }
      return games;
    }, { timeout: 30000, maxWait: 10000 }).catch((e) => {
      if (isSeriesSlotConflict(e)) throw httpError(SERIES_SLOT_CONFLICT_MESSAGE, 409);
      throw e;
    });
    for (const g of createdGames) gameScheduler.resyncGame(g);
    const firstGame = createdGames[0];
    // Notify invited friends about the first occurrence (same copy as single-game create).
    if (firstGame && invitedUserIds.length) {
      for (const invitedId of invitedUserIds) {
        notifyUserAddedToGame(notificationService, {
          userId: invitedId,
          adderName: creatorUser.name,
          adderId: creatorUser.id,
          game: firstGame,
          io,
        });
      }
    }

    // Notify series subscribers that a new game has been created
    if (firstGame && subscriberIds && subscriberIds.length) {
      const c = notifCopy.newSeriesGame({ game: firstGame });
      notificationService.sendNotificationToMany(
        subscriberIds.filter(id => id !== creatorUser.id),
        'NEW_SERIES_GAME',
        c.title,
        c.body,
        { gameId: firstGame.id, seriesId: firstGame.seriesId || series?.id, actorId: creatorUser.id, link: `/game/${firstGame.id}`, ...notifCopy.enData(c) },
        io
      ).catch(err => console.error('[NOTIFICATIONS] Failed to notify series subscribers', firstGame.id, err));
    }

    // Friends of the organizer who aren't in the group hear about it as a friend's new game, and
    // a public group game is announced to the city like any other.
    if (firstGame) {
      notifyNetworkOfNewGame(firstGame, creatorUser, io, {
        excludeIds: [...(subscriberIds || []), ...invitedUserIds],
      }).catch(err => console.error('[NOTIFICATIONS] Failed to notify network of new series game', firstGame.id, err));
    }

    return firstGame;
  }

  // Single instance flow (original behavior) with basic conflict check
  const conflict = await prisma.game.findFirst({ where: { fieldId: useFieldId, start } });
  if (conflict) {
    throw httpError('השעה הזו כבר תפוסה במגרש', 400);
  }

  // Transactional creation of Game + ChatRoom
  const created = await prisma.$transaction(async (tx) => {
    const game = await tx.game.create({
      data: {
        title,
        fieldId: useFieldId,
        ...(series ? { seriesId: series.id } : {}),
        start,
        duration: duration || 1,
        maxPlayers: Number(maxPlayers),
        teamSize: effectiveTeamSize,
        price: price ? parseInt(price) : null,
        isOpenToJoin: effectiveIsOpenToJoin,
        isFriendsOnly: effectiveIsFriendsOnly,
        friendsOnlyLinkPolicy: effectiveLinkPolicy,
        joinPolicy: effectiveJoinPolicy,
        lotteryEnabled: effectiveLotteryEnabled,
        ...(effectiveLotteryEnabled && lotteryAt ? { lotteryAt: new Date(String(lotteryAt)) } : {}),
        organizerInLottery: effectiveOrganizerInLottery,
        ...(pickDrawAt ? { pickDrawAt: new Date(String(pickDrawAt)), pickSessionStatus: 'DRAW_SCHEDULED' } : {}),
        ...(pickingStartsAt ? { pickingStartsAt: new Date(String(pickingStartsAt)) } : {}),
        description: description || '',
        welcomeMessage: effectiveWelcomeMessage || null,
        organizerId: creatorUser.id,
        requireClaimApproval: payload.requireClaimApproval === true,
        // Organizer: confirmed by default, or waitlisted if included in lottery
        participants: {
          create: [
            {
              userId: creatorUser.id,
              status: effectiveOrganizerInLottery ? 'WAITLISTED' : 'CONFIRMED'
            },
            ...invitedUserIds.map(uid => ({
              userId: uid,
              status: 'CONFIRMED'
            }))
          ]
        },
        roles: {
          create: { userId: creatorUser.id, role: 'ORGANIZER' }
        },
        sport: effectiveSport,
        registrationOpensAt: registrationOpensAt ? new Date(registrationOpensAt) : null,
        ...guestGameData(guestCfg, start, rawGuestOpensAt),
        friendsOnlyUntil: friendsOnlyUntil ? new Date(friendsOnlyUntil) : null
      },
      include: GAME_CREATE_INCLUDE,
    });

    // Create ChatRoom immediately within transaction
    await createGroupChatForGame(tx, game.id, [
      creatorUser.id,
      ...invitedUserIds,
    ]);

    if (initialRoster.length) {
      await require('./roster').insertPlayers(tx, game, creatorUser.id, initialRoster);
      return tx.game.findUnique({ where: { id: game.id }, include: GAME_CREATE_INCLUDE });
    }
    return game;
  }, { timeout: 20000, maxWait: 10000 });

  gameScheduler.resyncGame(created);

  // Viewer-agnostic payload for broadcasting to other users (city/friends rooms) — must not
  // carry the creator's own viewerParticipationStatus, since it would be misleading for them.
  const gamePayload = mapGameForClient(created);

  // Socket Notifications (Targeted Delta Update)
  if (io) {
    // 1. Notify City (live update for anyone currently connected & subscribed to the city room)
    // A friends-only game's roster and address must not go to the whole city room.
    if (created.field?.city && !isGameFriendsOnlyNow(created)) {
      io.to(`city_${created.field.city}`).emit('game:created', gamePayload);
    }

    // 2. Notify Friends
    try {
      const userWithFriends = await prisma.user.findUnique({
        where: { id: creatorUser.id },
        include: { friendshipsA: true, friendshipsB: true }
      });
      const friendIds = [
        ...(userWithFriends?.friendshipsA || []).map(f => f.userBId),
        ...(userWithFriends?.friendshipsB || []).map(f => f.userAId)
      ];
      friendIds.forEach(fid => {
        io.to(`user_${fid}`).emit('game:created', gamePayload);
      });
    } catch (e) {
      console.error("Error notifying friends", e);
    }
  }

  // 3. Friends of the creator + (public games only) users in the city, per their preferences.
  // Runs after the response and never blocks game creation if it fails.
  const invitedAccounts = [...invitedUserIds, ...initialRoster.map(p => p.friendId).filter(Boolean)];
  notifyNetworkOfNewGame(created, creatorUser, io, { excludeIds: invitedAccounts })
    .catch(err => console.error('[NOTIFICATIONS] Failed to notify network of new game', created.id, err));

  // 4. Friends invited at create-time get the same immediate "added to game" notification
  // as when a manager adds them later via POST /participants.
  for (const invitedId of invitedAccounts) {
    notifyUserAddedToGame(notificationService, {
      userId: invitedId,
      adderName: creatorUser.name,
      adderId: creatorUser.id,
      game: created,
      io,
    });
  }

  return created;
}

/**
 * Runs the full games search: text/city/sport/open-to-join filters, spatial bounding-box
 * filtering, and the extended (2nd-degree) social-network Recursive CTE lookup. Returns
 * client-ready mapped results (via `mapGameForSearchClient`), deduplicated by series.
 */
async function searchGames(queryParams, viewerId, { dedupe = true, ranked = false, isAdmin = false } = {}) {
  const now = new Date();
  const { fieldId, date, isOpenToJoin, q, city, minLat, maxLat, minLng, maxLng, sport, networkGames } = queryParams || {};
  const where = {};
  if (fieldId) where.fieldId = String(fieldId);
  if (typeof isOpenToJoin !== 'undefined') where.isOpenToJoin = String(isOpenToJoin) === 'true';

  // Handle Extended Social Network (Recursive CTE for 2nd degree friends)
  if (networkGames === 'true' && viewerId) {
    try {
      const friends = await prisma.$queryRaw`
        WITH RECURSIVE social_network AS (
          SELECT 
            CASE WHEN "userAId" = ${viewerId} THEN "userBId" ELSE "userAId" END AS user_id,
            1 AS depth
          FROM "Friendship"
          WHERE "userAId" = ${viewerId} OR "userBId" = ${viewerId}

          UNION

          SELECT 
            CASE WHEN f."userAId" = sn.user_id THEN f."userBId" ELSE f."userAId" END,
            sn.depth + 1
          FROM "Friendship" f
          INNER JOIN social_network sn ON f."userAId" = sn.user_id OR f."userBId" = sn.user_id
          WHERE sn.depth < 2
        )
        SELECT DISTINCT user_id FROM social_network WHERE user_id != ${viewerId};
      `;
      const friendIds = friends.map((f) => f.user_id);
      if (friendIds.length > 0) {
        where.participants = {
          some: {
            userId: { in: friendIds }
          }
        };
      } else {
        // Force no results if user has no friends at all in their network
        where.id = 'none';
      }
    } catch (dbErr) {
      console.error('Recursive CTE Social Network query failed:', dbErr);
    }
  }

  if (ranked) {
    where.start = searchWindow(queryParams, now);
    where.status = 'OPEN';
  } else if (date) {
    where.start = buildActiveGameStartFilter(date);
  } else {
    // Filter out games that started more than 30 minutes ago.
    where.start = { gte: getActiveGameStartCutoff() };
  }

  if (sport) {
    where.sport = String(sport);
  }

  // Add text search
  if (q) {
    where.OR = [
      { title: { contains: String(q), mode: 'insensitive' } },
      { description: { contains: String(q), mode: 'insensitive' } },
      { field: { name: { contains: String(q), mode: 'insensitive' } } },
      // Address text: the free-form spot a game was pinned at, and the listed field's address.
      { customLocation: { contains: String(q), mode: 'insensitive' } },
      { field: { location: { contains: String(q), mode: 'insensitive' } } },
      { field: { street: { contains: String(q), mode: 'insensitive' } } },
      { field: { neighborhood: { contains: String(q), mode: 'insensitive' } } }
    ];
  }

  // Add city filter (aliases like "תל אביב" / "Tel Aviv" match the canonical DB spelling).
  // Guard with .trim() -- a whitespace-only city normalizes to "", and prismaFieldCityFilter
  // returns {} (no constraint) for that, which would otherwise silently drop the filter
  // entirely instead of leaving it unapplied like an omitted city param.
  if (city && String(city).trim()) {
    where.field = { ...where.field, ...prismaFieldCityFilter(city) };
  }

  // Add Bounding Box filter (Spatial bounds)
  if (minLat && maxLat && minLng && maxLng) {
    const boundsWhere = {
      OR: [
        {
          customLat: { gte: parseFloat(minLat), lte: parseFloat(maxLat) },
          customLng: { gte: parseFloat(minLng), lte: parseFloat(maxLng) }
        },
        {
          field: {
            lat: { gte: parseFloat(minLat), lte: parseFloat(maxLat) },
            lng: { gte: parseFloat(minLng), lte: parseFloat(maxLng) }
          }
        }
      ]
    };

    // Both the text search and the bounds are OR groups, so they have to be AND-ed together
    // *inside* `where` -- the other scalar filters on `where` (start cutoff/date, sport,
    // fieldId, network participants, city) must stay alongside them, not be dropped.
    if (where.OR) {
      where.AND = [{ OR: where.OR }, boundsWhere];
      delete where.OR;
    } else {
      where.OR = boundsWhere.OR;
    }
  }

  const visibility = buildVisibilityWhere(viewerId);
  // Combine base visibility rules with query rules
  const notCancelled = { status: { not: 'CANCELLED' } };
  const finalWhere = { AND: [visibility, notCancelled, where] };

  const games = await prisma.game.findMany({
    where: finalWhere,
    select: ranked ? {
      ...SEARCH_GAME_SELECT,
      membersOnlyPriority: true,
      guestRegistrationOpensAt: true,
      lotteryEnabled: true,
      lotteryExecutedAt: true,
    } : SEARCH_GAME_SELECT,
    orderBy: { start: 'asc' },
    // Ranked search sorts by availability and distance in memory, so a cut by start date would drop
    // better matches before they are ranked. Its own offset/limit bound the response.
    ...(ranked ? {} : { take: MAX_LIST_GAMES }),
  });

  if (ranked) {
    for (const game of games) {
      if (isGuestWindowClosed(game, now) && !game.participants.some(p => p.userId === viewerId)) {
        game.registrationRestricted = !(await isGameInsider(prisma, game, viewerId, { isAdmin }));
      }
    }
    const matches = rankGames(games, queryParams, now);
    const seen = new Set();
    const results = [];
    const { offset = 0, limit = 5 } = queryParams;
    let skipped = 0;
    for (const { game, openSpots, distanceKm } of matches) {
      if (dedupe && game.seriesId && seen.has(game.seriesId)) continue;
      // Distance and ordering can reveal hidden addresses. Exclude outsiders
      // before counting series, offsets or the lookahead row.
      if (isGameFriendsOnlyNow(game) && await getGameAccess(prisma, game, viewerId, { isAdmin }) !== 'FULL') continue;
      if (game.seriesId) seen.add(game.seriesId);
      if (skipped++ < offset) continue;
      results.push({ ...mapGameForSearchClient(game, viewerId), openSpots, distanceKm });
      if (results.length > limit) break; // One lookahead row signals another page.
    }
    return results;
  }

  const deduped = dedupe ? deduplicateSeriesGames(games) : games;
  return mapListForViewer(deduped, viewerId);
}

const GAME_FULL_INCLUDE = {
  field: true,
  series: { select: { imageUrl: true } },
  participants: { include: { user: true, guest: guestNameInclude } },
  roles: { include: { user: true } },
  teams: true,
};

const GAME_DETAIL_INCLUDE = {
  field: true,
  series: { select: { imageUrl: true } },
  participants: { include: { user: true, team: true, guest: guestNameInclude } },
  roles: { include: { user: true } },
  teams: true,
};

async function convertGameToSeries(gameId, copyParticipants, creatorUserId, isAdmin, io) {
  const existing = await prisma.game.findUnique({
    where: { id: gameId },
    include: { field: true, participants: true, roles: true }
  });
  if (!existing) throw httpError('Game not found', 404);
  if (existing.seriesId) throw httpError('Game is already part of a series', 400);

  const level = await getRoleLevel(gameId, creatorUserId);
  if (level < ROLE_LEVEL.ORGANIZER && !isAdmin) {
    throw httpError('Not allowed', 403);
  }

  const start = new Date(existing.start);
  // Series time / weekday are Jerusalem wall-clock values (like every other stored series time).
  // getHours()/getDay() use the *server's* timezone (UTC on the host), which made an 18:00 Israel
  // game produce a series stored as 15:00.
  const time = formatJerusalemTime(start);

  const series = await prisma.gameSeries.create({
    data: {
      title: existing.title,
      organizerId: existing.organizerId,
      fieldId: existing.fieldId || null,
      fieldName: existing.field?.name || '',
      fieldLocation: existing.field?.location || '',
      price: existing.price ?? existing.field?.price ?? 0,
      maxPlayers: existing.maxPlayers,
      dayOfWeek: getJerusalemDayHour(start).dayOfWeek,
      time,
      duration: Number(existing.duration),
      isActive: true,
      sport: existing.sport,
      isOpenToJoin: existing.isOpenToJoin,
      isFriendsOnly: existing.isFriendsOnly,
      friendsOnlyLinkPolicy: existing.friendsOnlyLinkPolicy,
      joinPolicy: existing.joinPolicy,
      lotteryEnabled: existing.lotteryEnabled,
      organizerInLottery: existing.organizerInLottery,
      teamSize: existing.teamSize,
      // The new group starts with the game's description as its own (editable in the group settings).
      description: existing.description || null,
      welcomeMessage: existing.welcomeMessage,
      membersOnlyPriority: existing.membersOnlyPriority,
      guestRegistrationOpenHours: existing.guestRegistrationOpensAt
        ? (start.getTime() - new Date(existing.guestRegistrationOpensAt).getTime()) / 3600000
        : null,
      guestWelcomeMessage: existing.guestWelcomeMessage,
      guestDescription: existing.guestDescription,
      guestPrice: existing.guestPrice,
      autoOpenRegistrationHours: existing.registrationOpensAt
        ? (start.getTime() - new Date(existing.registrationOpensAt).getTime()) / 3600000
        : null
    },
  });

  // The series organizer (the game's organizer) is the group's first member. This is not
  // necessarily the caller: an admin converting someone else's game must not become a MANAGER.
  await prisma.seriesParticipant.upsert({
    where: { seriesId_userId: { seriesId: series.id, userId: existing.organizerId } },
    update: { role: 'MANAGER' },
    create: { seriesId: series.id, userId: existing.organizerId, role: 'MANAGER' },
  });

  if (copyParticipants) {
    const uniqueUserIds = Array.from(new Set(
      (existing.participants || [])
        .filter((p) => p.status === 'CONFIRMED')
        .map((p) => p.userId)
        .filter(Boolean)
    ));
    const upserts = uniqueUserIds.map(uid =>
      prisma.seriesParticipant.upsert({
        where: { seriesId_userId: { seriesId: series.id, userId: uid } },
        update: {},
        create: { seriesId: series.id, userId: uid }
      })
    );
    if (upserts.length) await prisma.$transaction(upserts);
  }

  const updated = await prisma.game.update({
    where: { id: gameId },
    data: { seriesId: series.id },
    include: GAME_FULL_INCLUDE,
  });

  const subs = await prisma.seriesParticipant.findMany({
    where: { seriesId: series.id },
    select: { userId: true }
  });
  const subscriberIds = Array.from(new Set((subs || []).map(s => s.userId).filter(Boolean)));

  const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
  const createOps = [];
  for (let i = 1; i <= 4; i++) {
    const occStart = new Date(start.getTime() + i * oneWeekMs);
    const participantsCreate = buildOccurrenceParticipants({
      organizerId: existing.organizerId,
      organizerInLottery: existing.organizerInLottery,
      maxPlayers: existing.maxPlayers,
      invitedUserIds: [],
      subscriberIds,
    });

    createOps.push({
      participantIds: participantsCreate.map((p) => p.userId),
      data: {
        title: existing.title,
        fieldId: existing.fieldId,
        seriesId: series.id,
        start: occStart,
        duration: existing.duration,
        maxPlayers: existing.maxPlayers,
        price: existing.price ?? existing.field?.price ?? 0,
        teamSize: existing.teamSize,
        customLat: existing.customLat,
        customLng: existing.customLng,
        customLocation: existing.customLocation,
        isOpenToJoin: existing.isOpenToJoin,
        isFriendsOnly: existing.isFriendsOnly,
        friendsOnlyLinkPolicy: existing.friendsOnlyLinkPolicy,
        joinPolicy: existing.joinPolicy,
        welcomeMessage: existing.welcomeMessage,
        lotteryEnabled: existing.lotteryEnabled,
        ...(existing.lotteryEnabled && existing.lotteryAt ? { lotteryAt: new Date(existing.lotteryAt) } : {}),
        organizerInLottery: existing.organizerInLottery,
        description: existing.description || '',
        organizerId: existing.organizerId,
        participants: { create: participantsCreate },
        roles: { create: { userId: existing.organizerId, role: 'ORGANIZER' } },
        sport: existing.sport,
        registrationOpensAt: (existing.registrationOpensAt)
          ? new Date(occStart.getTime() - (start.getTime() - new Date(existing.registrationOpensAt).getTime()))
          : null,
        membersOnlyPriority: existing.membersOnlyPriority,
        guestRegistrationOpensAt: existing.guestRegistrationOpensAt
          ? new Date(occStart.getTime() - (start.getTime() - new Date(existing.guestRegistrationOpensAt).getTime()))
          : null,
        guestWelcomeMessage: existing.guestWelcomeMessage,
        guestDescription: existing.guestDescription,
        guestPrice: existing.guestPrice,
      },
    });
  }

  const createdGames = await prisma.$transaction(async (tx) => {
    const games = [];
    for (const occ of createOps) {
      const game = await tx.game.create({ data: occ.data, include: GAME_FULL_INCLUDE });
      await createGroupChatForGame(tx, game.id, occ.participantIds);
      games.push(game);
    }
    return games;
  }, { timeout: 30000, maxWait: 10000 });
  for (const g of createdGames) gameScheduler.resyncGame(g);

  const seriesPayload = {
    id: series.id,
    name: series.title || 'Series',
    fieldName: series.fieldName,
    time: series.time,
    dayOfWeek: series.dayOfWeek,
    subscriberCount: subscriberIds.length,
    sport: series.sport,
    subscriberIds,
  };

  if (io) {
    io.emit('series:created', seriesPayload);
  }

  // Notify subscribers about the newly created future games
  if (subscriberIds && subscriberIds.length) {
    const recipients = subscriberIds.filter(id => id !== creatorUserId);
    for (const g of createdGames) {
      const c = notifCopy.newSeriesGame({ game: g });
      notificationService.sendNotificationToMany(
        recipients,
        'NEW_SERIES_GAME',
        c.title,
        c.body,
        { gameId: g.id, seriesId: series.id, actorId: creatorUserId, link: `/game/${g.id}`, ...notifCopy.enData(c) },
        io
      ).catch(err => console.error('[NOTIFICATIONS] Failed to notify series subscribers', g.id, err));
    }
  }

  return {
    game: mapGameForClient(updated, creatorUserId),
    created: createdGames.map(g => mapGameForClient(g, creatorUserId)),
    seriesId: series.id,
  };
}

/**
 * Resolve an existing fieldId or create a new Field from newField / custom coords.
 * Returns null when the body does not request a location change.
 */
async function resolveFieldUpdateFromBody(body) {
  const { fieldId, newField, customLat, customLng, customLocation } = body || {};
  const latNum = typeof customLat === 'undefined' ? NaN : parseFloat(String(customLat));
  const lngNum = typeof customLng === 'undefined' ? NaN : parseFloat(String(customLng));
  const hasFieldId = !!fieldId;
  const hasNewFieldText = !!(newField && (String(newField.name || '').trim() || String(newField.location || '').trim()));
  const hasCoords = Number.isFinite(latNum) && Number.isFinite(lngNum);

  if (!hasFieldId && !hasNewFieldText && !hasCoords) {
    return null;
  }

  let useFieldId = hasFieldId ? String(fieldId) : null;

  if (!useFieldId && (newField || hasCoords)) {
    const fallbackCoords = hasCoords ? `${latNum.toFixed(5)}, ${lngNum.toFixed(5)}` : '';
    const rawName = (newField?.name && String(newField.name).trim())
      || (customLocation && String(customLocation).trim())
      || `Custom spot ${fallbackCoords}`;
    const rawLocation = (newField?.location && String(newField.location).trim())
      || (customLocation && String(customLocation).trim())
      || fallbackCoords
      || 'Custom';
    const name = sanitizeFreeText(rawName, FIELD_NAME_MAX_LENGTH);
    const location = sanitizeFreeText(rawLocation, FIELD_LOCATION_MAX_LENGTH);
    const createdField = await prisma.field.create({
      data: {
        name,
        location,
        price: 0,
        rating: 0,
        image: 'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?w=400&h=300&fit=crop',
        available: false,
        type: 'OPEN',
        ...(Number.isFinite(latNum) ? { lat: latNum } : {}),
        ...(Number.isFinite(lngNum) ? { lng: lngNum } : {}),
      },
    });
    useFieldId = createdField.id;
  }

  const field = await prisma.field.findUnique({ where: { id: useFieldId } });
  if (!field) throw httpError('Field not found', 404);

  return {
    fieldId: useFieldId,
    ...(typeof customLat !== 'undefined' ? { customLat: Number.isFinite(latNum) ? latNum : null } : {}),
    ...(typeof customLng !== 'undefined' ? { customLng: Number.isFinite(lngNum) ? lngNum : null } : {}),
    ...(typeof customLocation !== 'undefined' ? { customLocation: customLocation || null } : {}),
  };
}

/**
 * Permission gate for a game's cover photo: same audience as patchGame (organizer or a MANAGER+
 * role) plus admins. Cancelled games can't gain a new photo, but their photo can still be removed.
 */
async function loadGameForImageEdit(gameId, userId, isAdmin, { forUpload = false } = {}) {
  const game = await prisma.game.findUnique({
    where: { id: gameId },
    select: { id: true, organizerId: true, imageUrl: true, status: true },
  });
  if (!game) throw httpError('Game not found', 404);
  if (!isAdmin && game.organizerId !== userId && (await getRoleLevel(gameId, userId)) < ROLE_LEVEL.MANAGER) {
    throw httpError('Not allowed', 403);
  }
  if (forUpload && game.status === 'CANCELLED') throw httpError('Game was cancelled', 400);
  return game;
}

async function patchGame(gameId, body, userId, io) {
  const {
    time, date, start, maxPlayers, sport, registrationOpensAt,
    title, friendsOnlyUntil, isFriendsOnly, friendsOnlyLinkPolicy, teamSize, joinPolicy,
    pickDrawAt, pickingStartsAt, duration, description, welcomeMessage, price,
    membersOnlyPriority, guestRegistrationOpensAt, guestWelcomeMessage, guestDescription, guestPrice,
  } = body || {};

  const game = await prisma.game.findUnique({
    where: { id: gameId },
    include: GAME_DETAIL_INCLUDE,
  });
  if (!game) throw httpError('Game not found', 404);

  const level = await getRoleLevel(gameId, userId);
  const isOrganizer = game.organizerId === userId;
  if (!isOrganizer && level < ROLE_LEVEL.MANAGER) {
    throw httpError('Not allowed', 403);
  }
  // Editing could re-open joining (isOpenToJoin, registration times) on a cancelled game.
  if (game.status === 'CANCELLED') throw httpError('Game was cancelled', 400);

  const updates = {};
  if (start) {
    const parsedStart = new Date(start);
    if (!Number.isNaN(parsedStart.getTime())) {
      updates.start = parsedStart;
    }
  } else {
    if (typeof time === 'string' && /^\d{2}:\d{2}$/.test(time)) {
      const [hhStr, mmStr] = time.split(':');
      const hh = parseInt(hhStr, 10);
      const mm = parseInt(mmStr, 10);
      if (Number.isInteger(hh) && Number.isInteger(mm)) {
        const newStart = new Date(game.start);
        newStart.setHours(hh, mm, 0, 0);
        updates.start = newStart;
      }
    }
    if (typeof date === 'string') {
      const d = new Date(date);
      if (!Number.isNaN(d.getTime())) {
        const newStart = new Date(updates.start || game.start);
        newStart.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
        updates.start = newStart;
      }
    }
  }

  if (maxPlayers !== undefined) {
    const mp = parseInt(maxPlayers, 10);
    if (!isNaN(mp) && mp > 0) updates.maxPlayers = mp;
  }

  if (teamSize !== undefined) {
    const ts = parseInt(teamSize, 10);
    if (!isNaN(ts) && ts > 0) updates.teamSize = ts;
    else if (teamSize === null) updates.teamSize = null;
  }

  if (typeof sport === 'string') {
    const s = sport.toUpperCase();
    if (Object.values(SportType).includes(s)) updates.sport = s;
  }

  if (registrationOpensAt !== undefined) {
    updates.registrationOpensAt = registrationOpensAt ? new Date(registrationOpensAt) : null;
  }
  if (typeof title !== 'undefined') updates.title = title;
  if (friendsOnlyUntil !== undefined) {
    updates.friendsOnlyUntil = friendsOnlyUntil ? new Date(friendsOnlyUntil) : null;
  }
  if (typeof isFriendsOnly === 'boolean') updates.isFriendsOnly = isFriendsOnly;
  if (normalizeLinkPolicy(friendsOnlyLinkPolicy)) updates.friendsOnlyLinkPolicy = friendsOnlyLinkPolicy;
  if (joinPolicy === 'INSTANT' || joinPolicy === 'REQUIRES_APPROVAL') {
    updates.joinPolicy = joinPolicy;
  }
  if (typeof duration !== 'undefined') {
    const d = Number(duration);
    if (!Number.isNaN(d) && d > 0) updates.duration = d;
  }
  if (typeof description !== 'undefined') updates.description = description || '';
  if (typeof welcomeMessage !== 'undefined') updates.welcomeMessage = welcomeMessage || null;
  if (typeof price !== 'undefined') {
    updates.price = price === null || price === '' ? null : Number(price);
  }
  // Per-game override of the group's members/guests settings.
  if (typeof membersOnlyPriority === 'boolean') updates.membersOnlyPriority = membersOnlyPriority;
  if (guestRegistrationOpensAt !== undefined) {
    updates.guestRegistrationOpensAt = guestRegistrationOpensAt ? new Date(guestRegistrationOpensAt) : null;
  }
  if (typeof guestWelcomeMessage !== 'undefined') {
    updates.guestWelcomeMessage = sanitizeFreeText(guestWelcomeMessage, DESCRIPTION_MAX_LENGTH) || null;
  }
  if (typeof guestDescription !== 'undefined') {
    updates.guestDescription = sanitizeFreeText(guestDescription, DESCRIPTION_MAX_LENGTH) || null;
  }
  if (typeof guestPrice !== 'undefined') {
    const gp = guestPrice === null || guestPrice === '' ? null : Number(guestPrice);
    if (gp !== null && !(Number.isInteger(gp) && gp >= 0)) throw httpError('guestPrice must be a non-negative integer', 400);
    updates.guestPrice = gp;
  }
  {
    const effOn = updates.membersOnlyPriority ?? game.membersOnlyPriority;
    const effMembers = updates.registrationOpensAt !== undefined ? updates.registrationOpensAt : game.registrationOpensAt;
    const effGuests = updates.guestRegistrationOpensAt !== undefined ? updates.guestRegistrationOpensAt : game.guestRegistrationOpensAt;
    if (effOn && !isGuestWindowOrderValid(effMembers, effGuests)) {
      throw httpError('Guest registration must not open before the members registration', 400, { code: 'GUEST_WINDOW_BEFORE_MEMBERS' });
    }
  }

  const fieldUpdate = await resolveFieldUpdateFromBody(body);
  if (fieldUpdate) Object.assign(updates, fieldUpdate);

  // Organizer-only pick schedule (also editable via dedicated pick-session route)
  if (isOrganizer) {
    if (typeof pickDrawAt !== 'undefined') {
      updates.pickDrawAt = pickDrawAt ? new Date(String(pickDrawAt)) : null;
      if (updates.pickDrawAt && updates.pickDrawAt > new Date()) {
        updates.pickDrawExecutedAt = null;
        updates.pickSessionStatus = 'DRAW_SCHEDULED';
        updates.pickTurnOrder = null;
        updates.pickCurrentTurnIndex = 0;
      } else if (updates.pickDrawAt) {
        updates.pickSessionStatus = 'DRAW_SCHEDULED';
      } else if (!game.pickDrawExecutedAt) {
        updates.pickSessionStatus = 'IDLE';
      }
    }
    if (typeof pickingStartsAt !== 'undefined') {
      updates.pickingStartsAt = pickingStartsAt ? new Date(String(pickingStartsAt)) : null;
      if (updates.pickingStartsAt && updates.pickingStartsAt > new Date()) {
        updates.pickingOpenedAt = null;
      }
    }
  }

  if (Object.keys(updates).length === 0) {
    throw httpError('No valid fields to update', 400);
  }

  const updated = await prisma.game.update({
    where: { id: gameId },
    data: updates,
    include: GAME_DETAIL_INCLUDE,
  }).catch((e) => {
    // PATCH is the path both apps use to edit a game; moving an occurrence onto another one's slot.
    if (isSeriesSlotConflict(e)) throw httpError(SERIES_SLOT_CONFLICT_MESSAGE, 409);
    throw e;
  });
  gameScheduler.resyncGame(updated);
  broadcastGameUpdate(io, gameId, updated).catch(err =>
    console.error('[SOCKET] Failed to broadcast game update', gameId, err)
  );
  return mapGameForClient(updated, userId);
}

async function updateGame(gameId, body, userId, io) {
  const game = await prisma.game.findUnique({ where: { id: gameId } });
  if (!game) throw httpError('Game not found', 404);
  if (game.organizerId !== userId) {
    throw httpError('Only organizer can update game', 403);
  }
  if (game.status === 'CANCELLED') throw httpError('Game was cancelled', 400);

  const {
    description: rawDescription, welcomeMessage: rawWelcomeMessage, isOpenToJoin, maxPlayers, lotteryEnabled, lotteryAt,
    organizerInLottery, title: rawTitle, sport, duration, teamSize, price,
    isFriendsOnly, friendsOnlyLinkPolicy, joinPolicy, registrationOpensAt, friendsOnlyUntil, start,
    pickDrawAt, pickingStartsAt,
  } = body || {};

  // Sanitize on write, same treatment as createGame (see TITLE_MAX_LENGTH etc. above).
  // sanitizeFreeText passes undefined/null through unchanged, so the `typeof x !== 'undefined'`
  // partial-update checks below keep working exactly as before for fields the caller omitted.
  const description = sanitizeFreeText(rawDescription, DESCRIPTION_MAX_LENGTH);
  const welcomeMessage = sanitizeFreeText(rawWelcomeMessage, DESCRIPTION_MAX_LENGTH);
  const title = sanitizeFreeText(rawTitle, TITLE_MAX_LENGTH);

  if (typeof maxPlayers !== 'undefined') {
    const confirmedCount = await prisma.participation.count({
      where: { gameId: game.id, status: 'CONFIRMED' },
    });
    if (Number(maxPlayers) < confirmedCount) {
      throw httpError('Max players cannot be less than current players', 400);
    }
  }

  const pickScheduleUpdates = {};
  if (typeof pickDrawAt !== 'undefined') {
    pickScheduleUpdates.pickDrawAt = pickDrawAt ? new Date(String(pickDrawAt)) : null;
    if (pickScheduleUpdates.pickDrawAt && pickScheduleUpdates.pickDrawAt > new Date()) {
      pickScheduleUpdates.pickDrawExecutedAt = null;
      pickScheduleUpdates.pickSessionStatus = 'DRAW_SCHEDULED';
      pickScheduleUpdates.pickTurnOrder = null;
      pickScheduleUpdates.pickCurrentTurnIndex = 0;
    } else if (pickScheduleUpdates.pickDrawAt) {
      pickScheduleUpdates.pickSessionStatus = 'DRAW_SCHEDULED';
    } else if (!game.pickDrawExecutedAt) {
      pickScheduleUpdates.pickSessionStatus = 'IDLE';
    }
  }
  if (typeof pickingStartsAt !== 'undefined') {
    pickScheduleUpdates.pickingStartsAt = pickingStartsAt ? new Date(String(pickingStartsAt)) : null;
    if (pickScheduleUpdates.pickingStartsAt && pickScheduleUpdates.pickingStartsAt > new Date()) {
      pickScheduleUpdates.pickingOpenedAt = null;
    }
  }

  const fieldUpdate = await resolveFieldUpdateFromBody(body);

  const updated = await prisma.game.update({
    where: { id: game.id },
    data: {
      ...(typeof description !== 'undefined' ? { description: description || '' } : {}),
      ...(typeof welcomeMessage !== 'undefined' ? { welcomeMessage: welcomeMessage || null } : {}),
      ...(typeof isOpenToJoin !== 'undefined' ? { isOpenToJoin: !!isOpenToJoin } : {}),
      ...(typeof maxPlayers !== 'undefined' ? { maxPlayers: Number(maxPlayers) } : {}),
      ...(typeof lotteryEnabled !== 'undefined' ? { lotteryEnabled: !!lotteryEnabled } : {}),
      ...(typeof organizerInLottery !== 'undefined' ? { organizerInLottery: !!organizerInLottery } : {}),
      ...(typeof lotteryAt !== 'undefined' ? { lotteryAt: lotteryAt ? new Date(String(lotteryAt)) : null } : {}),
      ...(typeof title !== 'undefined' ? { title: title || null } : {}),
      ...(typeof sport === 'string' ? { sport: sport.toUpperCase() } : {}),
      ...(typeof duration !== 'undefined' ? { duration: Number(duration) } : {}),
      ...(typeof teamSize !== 'undefined' ? { teamSize: teamSize ? Number(teamSize) : null } : {}),
      ...(typeof price !== 'undefined' ? { price: price ? Number(price) : null } : {}),
      ...(typeof isFriendsOnly !== 'undefined' ? { isFriendsOnly: !!isFriendsOnly } : {}),
      ...(normalizeLinkPolicy(friendsOnlyLinkPolicy) ? { friendsOnlyLinkPolicy } : {}),
      ...(typeof joinPolicy !== 'undefined' ? { joinPolicy } : {}),
      ...(typeof registrationOpensAt !== 'undefined'
        ? { registrationOpensAt: registrationOpensAt ? new Date(registrationOpensAt) : null }
        : {}),
      ...(typeof friendsOnlyUntil !== 'undefined'
        ? { friendsOnlyUntil: friendsOnlyUntil ? new Date(friendsOnlyUntil) : null }
        : {}),
      // Reminders dedupe per (user, game, start) in GameReminderSent, so an edited start is
      // reminded again without touching the retired Game.reminderSent flag.
      ...(typeof start !== 'undefined' ? { start: new Date(start) } : {}),
      ...(fieldUpdate || {}),
      ...pickScheduleUpdates,
    },
    include: { field: true, participants: { include: { user: true, guest: guestNameInclude } }, roles: { include: { user: true } }, teams: true },
  }).catch((e) => {
    // Game (seriesId, start) is unique: moving an occurrence onto another one's slot.
    if (isSeriesSlotConflict(e)) throw httpError(SERIES_SLOT_CONFLICT_MESSAGE, 409);
    throw e;
  });
  gameScheduler.resyncGame(updated);
  broadcastGameUpdate(io, gameId, updated).catch(err =>
    console.error('[SOCKET] Failed to broadcast game update', gameId, err)
  );
  return mapGameForClient(updated, userId);
}

/**
 * Soft-cancel a single game: keeps it (and its chat/roster) but flips status to CANCELLED, closes
 * joining, drops it from public listings and tells everyone on the roster. Deleting a game
 * (deleteGame) silently erases it for the people who had signed up.
 */
async function cancelGame(gameId, userId, isAdmin, io) {
  const game = await prisma.game.findUnique({ where: { id: gameId }, include: { participants: true } });
  if (!game) throw httpError('Game not found', 404);
  if (game.organizerId !== userId && !isAdmin) {
    throw httpError('Only organizer or admin can cancel game', 403);
  }
  if (game.status === 'COMPLETED') throw httpError('Game already completed', 400);

  const include = { field: true, participants: { include: { user: true, guest: guestNameInclude } }, roles: { include: { user: true } }, teams: true };

  // Compare-and-set on status so two concurrent cancels cannot both "win" (and both notify): only
  // the request that actually flips OPEN -> CANCELLED goes on to notify.
  const flipped = await prisma.game.updateMany({
    where: { id: gameId, status: 'OPEN', ...(isAdmin ? {} : { organizerId: userId }) },
    data: { status: 'CANCELLED', isOpenToJoin: false },
  });
  const updated = await prisma.game.findUnique({ where: { id: gameId }, include });
  if (flipped.count === 0) {
    if (!updated) throw httpError('Game not found', 404);
    if (!isAdmin && updated.organizerId !== userId) throw httpError('Organizer changed', 403);
    if (updated.status === 'COMPLETED') throw httpError('Game already completed', 400);
    return mapGameForClient(updated, userId); // already cancelled: idempotent, no second notification
  }
  gameScheduler.resyncGame(updated);

  const when = `${formatJerusalemDate(updated.start).split('-').reverse().join('/')} ${formatJerusalemTime(updated.start)}`;
  const cancelCopy = notifCopy.gameCancelled({ gameTitle: updated.title, when });
  const notified = new Set();
  for (const p of game.participants || []) {
    if (!p.userId || p.userId === userId || notified.has(p.userId)) continue;
    if (!['CONFIRMED', 'WAITLISTED', 'PENDING', 'NOT_SELECTED'].includes(p.status)) continue;
    notified.add(p.userId);
    notificationService.sendNotification(
      p.userId,
      'GAME_CANCELLED',
      cancelCopy.title,
      cancelCopy.body,
      { gameId, actorId: userId, link: `/game/${gameId}`, ...notifCopy.enData(cancelCopy) },
      io
    ).catch((err) => console.error('[NOTIFICATION] Failed to send game cancelled notification:', err));
  }

  broadcastGameUpdate(io, gameId, updated).catch((err) =>
    console.error('[SOCKET] Failed to broadcast game update', gameId, err)
  );
  return mapGameForClient(updated, userId);
}

async function deleteGame(gameId, userId, isAdmin, io) {
  const game = await prisma.game.findUnique({ where: { id: gameId } });
  if (!game) throw httpError('Game not found', 404);
  if (game.organizerId !== userId && !isAdmin) {
    throw httpError('Only organizer or admin can delete game', 403);
  }

  const chatIds = [gameId];
  if (game.managerPickChatId) chatIds.push(game.managerPickChatId);
  const removedChatMembers = await prisma.chatParticipant.findMany({
    where: { chatId: { in: chatIds } },
    select: { userId: true, chatId: true },
  });

  await prisma.$transaction([
    prisma.playerTrade.deleteMany({ where: { gameId } }),
    prisma.participation.deleteMany({ where: { gameId } }),
    prisma.gameRole.deleteMany({ where: { gameId } }),
    prisma.team.deleteMany({ where: { gameId } }),
    prisma.chatParticipant.deleteMany({ where: { chatId: gameId } }),
    prisma.chatRoom.deleteMany({ where: { id: gameId } }),
    ...(game.managerPickChatId
      ? [
          prisma.chatParticipant.deleteMany({ where: { chatId: game.managerPickChatId } }),
          prisma.chatRoom.deleteMany({ where: { id: game.managerPickChatId } }),
        ]
      : []),
    prisma.game.delete({ where: { id: gameId } }),
  ]);

  if (io) {
    leaveChatMemberships(io, removedChatMembers);
    io.emit('game:deleted', { gameIds: [gameId] });

    if (game.seriesId) {
      try {
        const nextGame = await prisma.game.findFirst({
          where: {
            seriesId: game.seriesId,
            start: { gt: new Date() },
            id: { not: gameId },
          },
          orderBy: { start: 'asc' },
          include: GAME_FULL_INCLUDE,
        });
        if (nextGame && !isGameFriendsOnlyNow(nextGame)) {
          io.emit('game:created', mapGameForClient(nextGame));
        }
      } catch (heirError) {
        console.error('Failed to promote heir game', heirError);
      }
    }
  }

  return { message: 'Game deleted successfully' };
}

async function getPublicGames(query, viewerId) {
  const { fieldId, date, isOpenToJoin } = query || {};
  const where = {
    AND: [
      { status: 'OPEN' },
      {
        OR: [
          { isFriendsOnly: false },
          { friendsOnlyUntil: { lte: new Date() } },
        ],
      },
    ],
  };
  if (fieldId) where.AND.push({ fieldId: String(fieldId) });
  if (typeof isOpenToJoin !== 'undefined') {
    where.AND.push({ isOpenToJoin: String(isOpenToJoin) === 'true' });
  }
  if (date) {
    where.AND.push({ start: buildActiveGameStartFilter(date) });
  } else {
    where.AND.push({ start: { gte: getActiveGameStartCutoff() } });
  }

  return fetchMappedListGames(where, viewerId);
}

async function getMyGames(userId) {
  const cutoff = getActiveGameStartCutoff();
  return fetchMappedListGames(
    {
      AND: [
        { status: 'OPEN' },
        { start: { gte: cutoff } },
        {
          OR: [
            { participants: { some: { userId } } },
            { organizerId: userId },
          ],
        },
      ],
    },
    userId
  );
}

async function getMyHistory(userId) {
  const { attachResults } = require('./userStatsService');
  const games = await fetchMappedListGames(
    {
      start: { lt: new Date() },
      OR: [
        { participants: { some: { userId, status: 'CONFIRMED' } } },
        { organizerId: userId },
      ],
    },
    userId,
    { orderBy: { start: 'desc' }, take: 50, dedupe: false }
  );
  return attachResults(userId, games);
}

async function getFriendsGames(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      friendshipsA: { select: { userBId: true } },
      friendshipsB: { select: { userAId: true } },
    },
  });
  if (!user) throw httpError('User not found', 404);

  const friendIds = [
    ...(user.friendshipsA || []).map((f) => f.userBId),
    ...(user.friendshipsB || []).map((f) => f.userAId),
  ];
  if (friendIds.length === 0) return [];

  return fetchMappedListGames(
    {
      AND: [
        buildVisibilityWhere(userId),
        { start: { gte: getActiveGameStartCutoff() } },
        { participants: { some: { userId: { in: friendIds } } } },
        { participants: { none: { userId } } },
      ],
    },
    userId
  );
}

async function getCityGames(city, viewerId) {
  if (!city || !String(city).trim()) return [];
  return fetchMappedListGames(
    {
      AND: [
        buildVisibilityWhere(viewerId),
        { start: { gte: getActiveGameStartCutoff() } },
        { field: prismaFieldCityFilter(city) },
      ],
    },
    viewerId
  );
}

async function getAllGames(viewerId) {
  return fetchMappedListGames(
    {
      AND: [
        buildVisibilityWhere(viewerId),
        { start: { gte: getActiveGameStartCutoff() } },
      ],
    },
    viewerId,
    { dedupe: false }
  );
}

async function getGamesByField(fieldId, viewerId) {
  return fetchMappedListGames(
    {
      AND: [
        buildVisibilityWhere(viewerId),
        { fieldId },
        { start: { gte: getActiveGameStartCutoff() } },
      ],
    },
    viewerId,
    { dedupe: false }
  );
}

async function getGamesByDate(date, viewerId) {
  return fetchMappedListGames(
    {
      AND: [
        buildVisibilityWhere(viewerId),
        { start: buildActiveGameStartFilter(date) },
      ],
    },
    viewerId,
    { dedupe: false }
  );
}

async function getTodayCityGames(city, viewerId) {
  // The Asia/Jerusalem day, whatever timezone the server runs in. Passing the active cutoff as
  // "now" keeps games that started within the grace period.
  const where = {
    start: searchWindow({ date: formatJerusalemDate(new Date()) }, getActiveGameStartCutoff()),
    ...(city && String(city).trim() ? { field: prismaFieldCityFilter(city) } : {}),
  };
  return fetchMappedListGames(
    { AND: [buildVisibilityWhere(viewerId), where] },
    viewerId,
    { dedupe: false }
  );
}

// A GET must not sit on a locked draw. Past this, the response uses the game already loaded
// and the draw keeps running; its own await stays inside this task so a late failure is logged
// and never becomes an unhandled rejection.
const GET_LOTTERY_DRAW_WAIT_MS = 2500;

function lotteryDrawIsOverdue(game, now = new Date()) {
  return !!(
    game
    && game.status !== 'CANCELLED'
    && game.lotteryEnabled
    && !game.lotteryExecutedAt
    && game.lotteryAt
    && now >= new Date(game.lotteryAt)
  );
}

async function drawLotteryForRead(gameId) {
  try {
    await gameScheduler.drawLottery(prisma, gameId);
    return await prisma.game.findUnique({
      where: { id: gameId },
      include: GAME_DETAIL_INCLUDE,
    });
  } catch (err) {
    console.error(`[LOTTERY] Lazy draw on GET failed for game ${gameId}:`, err);
    return null;
  }
}

function raceDraw(drawTask, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  return Promise.race([
    drawTask.then((reloaded) => ({ timedOut: false, reloaded })),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

async function getGameById(gameId, viewerId, { isAdmin = false } = {}) {
  let game = await prisma.game.findUnique({
    where: { id: gameId },
    include: GAME_DETAIL_INCLUDE,
  });
  if (!game) throw httpError('Game not found', 404);

  // Signed-out viewers see public games only. A friends-only game (either link policy) asks them
  // to sign in and reveals nothing about it; signed-in outsiders keep the 403 below.
  if (!viewerId && (await getGameAccess(prisma, game, null, { isAdmin })) !== 'FULL') {
    const err = httpError('Sign in to view this game', 401);
    err.code = 'SIGN_IN_REQUIRED';
    throw err;
  }

  // The draw timer was missed (process down at lotteryAt). Same lazy path as POST /join:
  // drawLottery holds lockGameRow, re-checks lotteryExecutedAt, and is a no-op if another
  // GET or join already claimed the draw. A throw or a draw that outlives the wait does not
  // fail this read; the next GET or join tries again, and a timed-out draw still finishes.
  if (lotteryDrawIsOverdue(game)) {
    const drawTask = drawLotteryForRead(game.id);
    const outcome = await raceDraw(drawTask, GET_LOTTERY_DRAW_WAIT_MS);
    if (!outcome.timedOut && outcome.reloaded) {
      game = outcome.reloaded;
    }
  }

  // Friends-only games: a BLOCKED link hides the game from outsiders; REQUEST_TO_JOIN shows it
  // but their join goes to the managers for approval (see POST /:id/join).
  const access = await getGameAccess(prisma, game, viewerId, { isAdmin });
  if (access === 'NONE') {
    const err = httpError('This game is for friends only', 403);
    err.code = 'GAME_FRIENDS_ONLY';
    throw err;
  }

  const chatRoom = await prisma.chatRoom.findUnique({ where: { id: game.id } });
  if (!chatRoom) {
    console.log(`[Self-Healing] Creating missing ChatRoom for game ${game.id}`);
    try {
      const activeIds = [
        game.organizerId,
        ...((game.participants || [])
          .filter((p) => p?.userId && ['CONFIRMED', 'WAITLISTED'].includes(p.status))
          .map((p) => p.userId)),
      ];
      await createGroupChatForGame(prisma, game.id, activeIds);
    } catch (e) {
      console.error('Failed to self-heal chat room', e);
    }
  }

  // Per-viewer response: an outsider sees the game as approval-gated, so the existing
  // "request to join" UI kicks in on web and mobile.
  const dto = applyViewerAccess(mapGameForClient(game, viewerId, { anonymous: !viewerId }), access);
  if (!viewerId) return toGuestGameView(dto);
  // Members-only priority: clients show the guest info / "guests open at" hint to non-members only.
  if (game.membersOnlyPriority) {
    dto.viewerIsInsider = await isGameInsider(prisma, game, viewerId, { isAdmin });
  }
  return dto;
}

async function getGameRatings(gameId, viewerId) {
  const game = await prisma.game.findUnique({
    where: { id: gameId },
    select: { id: true, start: true, status: true },
  });
  if (!game) throw httpError('Game not found', 404);

  const viewerConfirmed = await isConfirmedParticipant(gameId, viewerId);
  if (!viewerConfirmed) {
    throw httpError('Only confirmed participants can view ratings', 403);
  }

  if (!isGameRatingEligible(game)) {
    return { eligible: false, teammates: [] };
  }

  const [parts, existing] = await Promise.all([
    prisma.participation.findMany({
      where: { gameId, status: 'CONFIRMED', userId: { not: viewerId } },
      select: { user: { select: { id: true, name: true, imageUrl: true } } },
    }),
    prisma.userRating.findMany({
      where: { gameId, raterId: viewerId },
      select: { targetId: true, score: true },
    }),
  ]);

  const scoreByTarget = Object.fromEntries(existing.map(r => [r.targetId, r.score]));
  return {
    eligible: true,
    teammates: parts.filter(p => p.user).map(p => ({
      id: p.user.id,
      name: publicDisplayName(p.user.name),
      imageUrl: p.user.imageUrl,
      myScore: scoreByTarget[p.user.id] ?? null,
    })),
  };
}

module.exports = {
  prisma,
  notificationService,
  isSeriesSlotConflict,
  SERIES_SLOT_CONFLICT_MESSAGE,
  buildOccurrenceParticipants,
  mapGameForClient,
  toGuestGameView,
  loadGameForImageEdit,
  SEARCH_GAME_SELECT,
  mapGameForSearchClient,
  mapListForViewer,
  deduplicateSeriesGames,
  buildVisibilityWhere,
  ROLE_LEVEL,
  roleToLevel,
  getRoleLevel,
  canManageGame,
  notifyRosterAddition: options => notifyUserAddedToGame(notificationService, options),
  notifyWaitlistOffer,
  offerSpotToNextWaitlistUser,
  notifyOrganizerOfInstantJoin,
  notifyNetworkOfNewGame,
  notifyFriendsOfJoin,
  findCityGameRecipients,
  notifyOrganizerOfPendingRequest,
  notifyOrganizerOfWaitlistJoin,
  broadcastGameUpdate,
  notifyRequesterOfDecision,
  sendAutoWelcomeMessage,
  createGame,
  searchGames,
  convertGameToSeries,
  patchGame,
  updateGame,
  deleteGame,
  cancelGame,
  getPublicGames,
  getMyGames,
  getMyHistory,
  getFriendsGames,
  getCityGames,
  getAllGames,
  getGamesByField,
  getGamesByDate,
  getTodayCityGames,
  getGameById,
  getGameRatings,
  createGroupChatForGame,
};
