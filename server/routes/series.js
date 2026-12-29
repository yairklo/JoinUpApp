const { playerKey, participantName, canSeeGuestNames, guestNameInclude } = require('../utils/participantIdentity');
const express = require('express');
const { stripHiddenPhotoUrlsFromEmbeddedFields } = require('../utils/fieldPhotos');
const { pickSuccessorId } = require('../utils/pickSuccessor');
const { authenticateToken, attachOptionalUser } = require('../utils/auth');
const { prisma } = require('../lib/prisma');
const { leaveChatMemberships } = require('../utils/socketChatRooms');
const { createImageUpload, handleSingleUpload, absoluteUrlFor, deleteUploadedFile, isManagedUploadUrl } = require('../middleware/upload');
const { parseJerusalemTimeToUTC, formatJerusalemDate, formatJerusalemTime } = require('../utils/timezone');
const {
  resolveSeriesRegistrationOpensAt,
  seriesHasRegistrationRule,
  isValidRegistrationOpenDay,
  isValidRegistrationOpenTime,
} = require('../utils/seriesRegistrationRule');
const gameScheduler = require('../services/gameScheduler');
const { isSeriesSlotConflict, SERIES_SLOT_CONFLICT_MESSAGE, notificationService, mapGameForClient: mapGameForBroadcast } = require('../services/gameService');
const { sanitizeFreeText } = require('../utils/sanitize');
const { SPORT_KEYS } = require('../utils/sports');
const { getAgeInJerusalem } = require('../shared/ageGate');
const { getSeriesAccess, getSeriesJoinAccess, seriesVisibilityWhere, normalizeLinkPolicy, isGameFriendsOnlyNow } = require('../utils/friendsOnlyAccess');
const {
  isValidGuestOpenHours,
  resolveGuestRegistrationOpensAt,
  isGuestWindowOrderValid,
} = require('../utils/membersGuests');
const { publicDisplayName } = require('../utils/publicName');
const { getBlockedEitherWayIds } = require('../utils/blocks');
const notifCopy = require('../utils/notificationCopy');

const WELCOME_MESSAGE_MAX_LENGTH = 2000;
const DESCRIPTION_MAX_LENGTH = 2000;
const MIN_MAX_PLAYERS = 2;
const FIELD_NAME_MAX_LENGTH = 200;
const FIELD_LOCATION_MAX_LENGTH = 300;

const router = express.Router();
const seriesImageUpload = createImageUpload('series');

function seriesFriendsOnly(res) {
  return res.status(403).json({ error: 'This group is for friends only', code: 'SERIES_FRIENDS_ONLY' });
}

function seriesDisplayName(series) {
  return series.title || series.fieldName || 'הקבוצה';
}

// Organizer, a MANAGER participant, or an admin may manage a series's settings/image.
async function canManageSeries(series, user) {
  if (!series || !user) return false;
  if (series.organizerId === user.id || user.isAdmin) return true;
  const participant = await prisma.seriesParticipant.findUnique({
    where: { seriesId_userId: { seriesId: series.id, userId: user.id } }
  });
  return participant?.role === 'MANAGER';
}

function mapGameForClient(game, viewerId) {
  if (!game) return game;
  const start = new Date(game.start);
  // Jerusalem wall-clock, not the server's timezone (see formatJerusalemDate/Time).
  const date = formatJerusalemDate(start);
  const time = formatJerusalemTime(start);
  const allParts = Array.isArray(game?.participants) ? game.participants : [];
  const confirmed = allParts.filter(p => p.status === 'CONFIRMED');
  const waitlisted = allParts.filter(p => p.status === 'WAITLISTED');
  const totalSignups = allParts.length;
  const confirmedCount = confirmed.length;
  const waitlistCount = waitlisted.length;
  const now = new Date();
  const lotteryAtIso = game.lotteryAt ? new Date(game.lotteryAt).toISOString() : null;
  const lotteryPending = !!game.lotteryEnabled && !game.lotteryExecutedAt && !!game.lotteryAt && now < new Date(game.lotteryAt);
  const overbooked = !!game.lotteryEnabled && !game.lotteryExecutedAt && totalSignups > game.maxPlayers;
  const showGuestNames = canSeeGuestNames(game, viewerId);
  const participants = confirmed.map(p => ({
    id: playerKey(p),
    name: participantName(p, showGuestNames, 'משתמש'),
    avatar: p.user?.imageUrl || null,
    teamId: p.teamId || null
  }));
  const waitlistParticipants = waitlisted.map(p => ({
    id: playerKey(p),
    name: participantName(p, showGuestNames, 'משתמש'),
    avatar: p.user?.imageUrl || null
  }));
  const managers = (game.roles || [])
    .filter(r => r.role !== 'ORGANIZER')
    .map(r => ({
      id: r.userId,
      name: publicDisplayName(r.user?.name, 'משתמש'),
      avatar: r.user?.imageUrl || null,
      role: r.role
    }));
  const teams = (game?.teams ? game.teams : []).map(t => {
    const playerIds = allParts
      .filter(p => p && p.teamId === t.id)
      .map(p => playerKey(p))
      .filter(Boolean);
    return {
      id: t.id,
      name: t.name,
      color: t.color,
      playerIds: playerIds || []
    };
  });
  return {
    id: game.id,
    title: game.title || null,
    seriesId: game.seriesId || null,
    fieldId: game.fieldId,
    fieldName: game.field?.name || '',
    fieldLocation: game.field?.location || '',
    isFriendsOnly: !!game.isFriendsOnly,
    friendsOnlyUntil: game.friendsOnlyUntil ? new Date(game.friendsOnlyUntil).toISOString() : null,
    lotteryEnabled: !!game.lotteryEnabled,
    lotteryAt: lotteryAtIso,
    organizerInLottery: !!game.organizerInLottery,
    fieldLat: typeof game.field?.lat === 'number' ? game.field.lat : null,
    fieldLng: typeof game.field?.lng === 'number' ? game.field.lng : null,
    customLat: typeof game.customLat === 'number' ? game.customLat : null,
    customLng: typeof game.customLng === 'number' ? game.customLng : null,
    customLocation: game.customLocation || null,
    date,
    time,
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
    teams: teams || [],
    sport: game.sport,
    city: game.field?.city || null,
    registrationOpensAt: game.registrationOpensAt ? new Date(game.registrationOpensAt).toISOString() : null,
    guestRegistrationOpensAt: game.guestRegistrationOpensAt ? new Date(game.guestRegistrationOpensAt).toISOString() : null,
    chatRoomId: game.id
  };
}

// List all active series
router.get('/active', attachOptionalUser, async (req, res) => {
  try {
    // Friends-only groups stay out of lists for anyone outside them, like friends-only games.
    const seriesList = await prisma.gameSeries.findMany({
      where: { AND: [{ isActive: true }, seriesVisibilityWhere(req.user?.id)] },
      include: {
        _count: { select: { subscribers: true } },
        subscribers: {
          select: { userId: true }
        }
      }
    });

    const organizers = await prisma.user.findMany({
      where: { id: { in: seriesList.map(s => s.organizerId) } },
      select: { id: true, name: true, imageUrl: true }
    });

    // GameSeries.fieldId has no relation, so resolve field photos in one query for the card fallback.
    const fieldIds = [...new Set(seriesList.map(s => s.fieldId).filter(Boolean))];
    const fields = fieldIds.length
      ? await prisma.field.findMany({ where: { id: { in: fieldIds } }, select: { id: true, image: true } })
      : [];
    const fieldImageById = new Map(fields.map(f => [f.id, f.image]));

    const userId = req.user?.id;
    const results = seriesList.map(s => {
      const org = organizers.find(u => u.id === s.organizerId);
      const isSubscribed = userId ? s.subscribers.some(sub => sub.userId === userId) : false;
      return {
        id: s.id,
        title: s.title || null,
        name: s.title || `${s.fieldName} • ${s.time}`,
        fieldName: s.fieldName,
        fieldLocation: s.fieldLocation,
        imageUrl: s.imageUrl || null,
        fieldImage: (s.fieldId && fieldImageById.get(s.fieldId)) || null,
        time: s.time,
        dayOfWeek: s.dayOfWeek,
        type: s.type,
        organizer: {
          id: org?.id || s.organizerId,
          name: publicDisplayName(org?.name, 'משתמש'),
          avatar: org?.imageUrl || ''
        },
        subscriberCount: s._count.subscribers,
        sport: s.sport,
        isSubscribed
      };
    });

    res.json(results);
  } catch (e) {
    console.error('List active series error:', e);
    res.status(500).json({ error: 'Failed to list active series' });
  }
});

// Public: series details (organizer, subscribers, upcoming games)
router.get('/:seriesId', authenticateToken, async (req, res) => {
  try {
    const { seriesId: rawId } = req.params;
    let seriesId = rawId;

    let series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });

    // Fallback: if not found, client may have sent a gameId instead of seriesId.
    if (!series) {
      const maybeGame = await prisma.game.findUnique({
        where: { id: seriesId },
        select: { id: true, seriesId: true }
      });
      if (maybeGame && maybeGame.seriesId) {
        series = await prisma.gameSeries.findUnique({ where: { id: maybeGame.seriesId } });
      }
    }

    if (!series) return res.status(404).json({ error: 'Series not found' });

    const viewerId = req.user?.id;
    const viewerAccess = await getSeriesAccess(prisma, series, viewerId, { isAdmin: !!req.user?.isAdmin });
    if (viewerAccess === 'NONE') return seriesFriendsOnly(res);

    // Use the actual series.id for all related queries
    seriesId = series.id;

    const [viewerRequest, canManage] = await Promise.all([
      viewerId
        ? prisma.seriesJoinRequest.findUnique({
            where: { seriesId_userId: { seriesId, userId: viewerId } },
            select: { status: true },
          })
        : null,
      req.user ? canManageSeries(series, req.user) : false,
    ]);
    const pendingJoinRequestCount = canManage
      ? await prisma.seriesJoinRequest.count({ where: { seriesId, status: 'PENDING' } })
      : undefined;

    const { includeAll } = req.query;
    const gameQueryArgs = {
      where: { seriesId, start: { gte: new Date() }, status: { not: 'CANCELLED' } },
      orderBy: { start: 'asc' },
      include: { participants: true }
    };

    // Only limit if not explicitly asked for all
    if (includeAll !== 'true') {
      gameQueryArgs.take = 10;
    }

    const [organizer, subscribers, upcoming, field] = await Promise.all([
      prisma.user.findUnique({
        where: { id: series.organizerId },
        select: { id: true, name: true, imageUrl: true }
      }),
      prisma.seriesParticipant.findMany({
        where: { seriesId },
        include: { user: { select: { id: true, name: true, imageUrl: true, birthDate: true } } }
      }),
      prisma.game.findMany(gameQueryArgs),
      series.fieldId
        ? prisma.field.findUnique({ where: { id: series.fieldId }, select: { lat: true, lng: true } })
        : Promise.resolve(null)
    ]);

    const upcomingGames = (upcoming || []).map(g => {
      const confirmed = (g.participants || []).filter(p => p.status === 'CONFIRMED').length;
      return {
        id: g.id,
        date: new Date(g.start).toISOString(),
        // Jerusalem wall-clock HH:mm, so clients don't have to re-derive it in the device timezone.
        time: formatJerusalemTime(g.start),
        currentPlayers: confirmed,
        maxPlayers: g.maxPlayers
      };
    });

    // Outsiders of a friends-only group get no member list; logged-out viewers never see minors.
    const visibleSubscribers = viewerAccess === 'REQUEST' ? [] : (subscribers || []).filter((s) => {
      if (viewerId) return true;
      const age = getAgeInJerusalem(s.user?.birthDate);
      return !(age !== null && age < 18);
    });

    const payload = {
      id: series.id,
      title: series.title || null,
      name: series.title || `${series.fieldName} • ${series.time}`,
      fieldId: series.fieldId ?? null,
      fieldName: series.fieldName,
      fieldLocation: series.fieldLocation,
      fieldLat: typeof field?.lat === 'number' ? field.lat : null,
      fieldLng: typeof field?.lng === 'number' ? field.lng : null,
      time: series.time,
      duration: series.duration,
      dayOfWeek: series.dayOfWeek ?? null,
      type: series.type,
      sport: series.sport,
      maxPlayers: series.maxPlayers,
      price: series.price,
      isOpenToJoin: series.isOpenToJoin,
      isFriendsOnly: series.isFriendsOnly,
      friendsOnlyLinkPolicy: series.friendsOnlyLinkPolicy,
      viewerAccess,
      viewerJoinRequestStatus: viewerRequest?.status || null,
      ...(canManage ? { pendingJoinRequestCount } : {}),
      joinPolicy: series.joinPolicy,
      lotteryEnabled: series.lotteryEnabled,
      organizerInLottery: series.organizerInLottery,
      teamSize: series.teamSize ?? null,
      welcomeMessage: series.welcomeMessage ?? null,
      membersOnlyPriority: series.membersOnlyPriority,
      guestRegistrationOpenHours: series.guestRegistrationOpenHours ?? null,
      guestDescription: series.guestDescription ?? null,
      guestPrice: series.guestPrice ?? null,
      // The guest welcome message is a private chat message to the joining guest, so only managers see it.
      ...(canManage ? { guestWelcomeMessage: series.guestWelcomeMessage ?? null } : {}),
      viewerIsMember: !!viewerId && (series.organizerId === viewerId || (subscribers || []).some((s) => s.userId === viewerId)),
      // Members-priority group: a non-member's subscribe becomes a join request even on a public group.
      viewerJoinRequiresApproval: !!series.membersOnlyPriority && !!viewerId && !req.user?.isAdmin
        && series.organizerId !== viewerId && !(subscribers || []).some((s) => s.userId === viewerId),
      autoOpenRegistrationHours: series.autoOpenRegistrationHours,
      registrationOpenDayOfWeek: series.registrationOpenDayOfWeek ?? null,
      registrationOpenTime: series.registrationOpenTime ?? null,
      description: series.description || null,
      imageUrl: series.imageUrl || null,
      organizer: {
        id: organizer?.id || series.organizerId,
        name: publicDisplayName(organizer?.name, 'משתמש'),
        avatar: organizer?.imageUrl || ''
      },
      subscriberCount: (subscribers || []).length,
      subscribers: visibleSubscribers.map(s => ({
        userId: s.userId,
        role: s.role || 'MEMBER',
        user: {
          id: s.user?.id || s.userId,
          name: publicDisplayName(s.user?.name, 'משתמש'),
          avatar: s.user?.imageUrl || ''
        }
      })),
      upcomingGames
    };

    return res.json(payload);
  } catch (e) {
    console.error('Series details error:', e);
    return res.status(500).json({ error: 'Failed to fetch series' });
  }
});

// Subscribe to a series (become a regular)
router.post('/:seriesId/subscribe', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const userId = req.user.id;
    // Ensure series exists
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });

    const access = await getSeriesJoinAccess(prisma, series, userId, { isAdmin: !!req.user?.isAdmin });
    if (access === 'NONE') return seriesFriendsOnly(res);
    if (access === 'REQUEST') {
      // Outsider on a friends-only or members-only-priority group: the managers approve the membership first.
      const existing = await prisma.seriesJoinRequest.findUnique({
        where: { seriesId_userId: { seriesId, userId } },
      });
      if (existing?.status === 'REJECTED') {
        return res.status(400).json({ error: 'Your request to join this group was declined', code: 'SERIES_JOIN_DECLINED' });
      }
      if (!existing) {
        await prisma.seriesJoinRequest.create({ data: { seriesId, userId } });
        const c = notifCopy.seriesJoinRequest({ name: publicDisplayName(req.user.name, null), groupName: seriesDisplayName(series) });
        notificationService.sendNotification(
          series.organizerId,
          'GAME_JOIN_REQUEST',
          c.title,
          c.body,
          { seriesId, userId, actorId: userId, link: `/series/${seriesId}`, ...notifCopy.enData(c) },
          req.io
        ).catch(err => console.error('[NOTIFICATIONS] Failed to notify series join request', seriesId, err));
      }
      return res.json({ ok: true, pending: true });
    }

    await prisma.seriesParticipant.upsert({
      where: { seriesId_userId: { seriesId, userId } },
      update: {},
      create: { seriesId, userId, role: 'MEMBER' }
    });

    // The user explicitly requested not to auto-register subscribers to upcoming games,
    // so they are just subscribed to the series for notifications.

    return res.json({ ok: true });
  } catch (e) {
    console.error('Series subscribe error:', e);
    return res.status(500).json({ error: 'Failed to subscribe to series' });
  }
});

// Unsubscribe from a series
router.delete('/:seriesId/subscribe', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const userId = req.user.id;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId }, select: { organizerId: true } });
    let successorId = null;
    if (series && series.organizerId === userId) {
      // The organizer may not leave without a successor (explicit, or auto-picked for old clients), so a group is
      // never left without an admin.
      successorId = typeof req.body?.successorId === 'string' ? req.body.successorId : '';
      if (!successorId) {
        // Old mobile builds don't send a successor: pick the earliest-joined member (adults first).
        const members = await prisma.seriesParticipant.findMany({
          where: { seriesId, userId: { not: userId } },
          select: { userId: true, createdAt: true, user: { select: { birthDate: true } } },
        });
        successorId = pickSuccessorId(members.map((m) => ({ userId: m.userId, createdAt: m.createdAt, birthDate: m.user?.birthDate })));
        if (!successorId) {
          return res.status(400).json({
            error: 'מנהל לא יכול לעזוב את הקבוצה בלי למנות מנהל אחר במקומו',
            code: 'ADMIN_SUCCESSOR_REQUIRED',
          });
        }
      }
      if (successorId === userId) {
        return res.status(400).json({ error: 'המנהל החדש חייב להיות חבר בקבוצה', code: 'INVALID_SUCCESSOR' });
      }
      // Lock the series row, then re-check inside the transaction: the successor may have left
      // (or the organizer changed) since the request started.
      const outcome = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "GameSeries" WHERE id = ${seriesId} FOR UPDATE`;
        const fresh = await tx.gameSeries.findUnique({ where: { id: seriesId }, select: { organizerId: true } });
        if (!fresh || fresh.organizerId !== userId) return 'CONFLICT';
        const member = await tx.seriesParticipant.findUnique({
          where: { seriesId_userId: { seriesId, userId: successorId } },
        });
        if (!member) return 'INVALID_SUCCESSOR';
        await tx.gameSeries.update({ where: { id: seriesId }, data: { organizerId: successorId } });
        await tx.seriesParticipant.update({
          where: { seriesId_userId: { seriesId, userId: successorId } },
          data: { role: 'MANAGER' },
        });
        await tx.seriesParticipant.deleteMany({ where: { seriesId, userId } });
        return 'OK';
      });
      if (outcome === 'INVALID_SUCCESSOR') {
        return res.status(400).json({ error: 'המנהל החדש חייב להיות חבר בקבוצה', code: 'INVALID_SUCCESSOR' });
      }
      if (outcome === 'CONFLICT') {
        return res.status(409).json({ error: 'מצב הקבוצה השתנה, נסה שוב', code: 'LEAVE_CONFLICT' });
      }
      return res.json({ ok: true });
    }
    const conflict = await prisma.$transaction(async (tx) => {
      // Same lock as the organizer's handoff: someone who was just appointed organizer must not
      // be dropped from the group by a leave that started before the handoff committed.
      await tx.$queryRaw`SELECT id FROM "GameSeries" WHERE id = ${seriesId} FOR UPDATE`;
      const fresh = await tx.gameSeries.findUnique({ where: { id: seriesId }, select: { organizerId: true } });
      if (fresh && fresh.organizerId === userId) return true;
      await tx.seriesParticipant.deleteMany({ where: { seriesId, userId } });
      // Also withdraws a pending join request (a declined one stays declined).
      await tx.seriesJoinRequest.deleteMany({ where: { seriesId, userId, status: 'PENDING' } });
      return false;
    });
    if (conflict) {
      return res.status(409).json({ error: 'מצב הקבוצה השתנה, נסה שוב', code: 'LEAVE_CONFLICT' });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('Series unsubscribe error:', e);
    return res.status(500).json({ error: 'Failed to unsubscribe from series' });
  }
});

// Update a series and optionally propagate to future games
router.patch('/:seriesId', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const {
      title,
      time,
      fieldId: requestedFieldId,
      fieldName,
      fieldLocation,
      price,
      maxPlayers,
      dayOfWeek,
      autoOpenRegistrationHours,
      registrationOpenDayOfWeek,
      registrationOpenTime,
      description,
      imageUrl,
      duration,
      sport,
      isOpenToJoin,
      isFriendsOnly,
      friendsOnlyLinkPolicy: rawLinkPolicy,
      joinPolicy,
      lotteryEnabled,
      organizerInLottery,
      teamSize,
      welcomeMessage,
      membersOnlyPriority,
      guestRegistrationOpenHours,
      guestWelcomeMessage,
      guestDescription,
      guestPrice,
      updateFutureGames = true,
    } = req.body || {};

    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    // imageUrl may only point at storage we manage if it is already this series' image.
    // Otherwise a manager could adopt someone else's upload URL and then delete it through
    // DELETE/POST /:seriesId/image. New images go through POST /:seriesId/image.
    if (typeof imageUrl === 'string' && isManagedUploadUrl(imageUrl) && imageUrl !== series.imageUrl) {
      return res.status(400).json({ error: 'Use the image upload endpoint to set a series image' });
    }

    // Block changing dayOfWeek for existing WEEKLY series in MVP
    const changingDay = typeof dayOfWeek !== 'undefined' && dayOfWeek !== null && series.type === 'WEEKLY';
    if (changingDay) {
      return res.status(400).json({ error: 'Changing dayOfWeek for existing WEEKLY series is not supported yet' });
    }

    if (typeof maxPlayers !== 'undefined' && !(Number.isInteger(Number(maxPlayers)) && Number(maxPlayers) >= MIN_MAX_PLAYERS)) {
      return res.status(400).json({ error: `maxPlayers must be an integer of at least ${MIN_MAX_PLAYERS}` });
    }
    if (typeof sport !== 'undefined' && !SPORT_KEYS.includes(sport)) {
      return res.status(400).json({ error: 'Invalid sport' });
    }
    if (typeof teamSize !== 'undefined' && teamSize !== null && !(Number.isInteger(Number(teamSize)) && Number(teamSize) >= 1)) {
      return res.status(400).json({ error: 'teamSize must be a positive integer or null' });
    }

    // Registration-open rule: either a fixed weekday + time (registrationOpenDayOfWeek/Time) or the
    // legacy relative autoOpenRegistrationHours. Setting one mode clears the other so the group
    // never has two competing rules.
    const ruleProvided = typeof registrationOpenDayOfWeek !== 'undefined' || typeof registrationOpenTime !== 'undefined';
    const hoursProvided = typeof autoOpenRegistrationHours !== 'undefined';
    let ruleDay = null;
    let ruleTime = null;
    if (ruleProvided) {
      const clearing = registrationOpenDayOfWeek === null && registrationOpenTime === null;
      if (!clearing) {
        ruleDay = Number(registrationOpenDayOfWeek);
        ruleTime = registrationOpenTime;
        if (!isValidRegistrationOpenDay(ruleDay) || !isValidRegistrationOpenTime(ruleTime)) {
          return res.status(400).json({
            error: 'registrationOpenDayOfWeek (0-6) and registrationOpenTime (HH:MM) must be set together, or both null',
          });
        }
        if (hoursProvided && autoOpenRegistrationHours !== null) {
          return res.status(400).json({ error: 'Set either a weekday+time registration rule or autoOpenRegistrationHours, not both' });
        }
      }
    }
    if (hoursProvided && autoOpenRegistrationHours !== null && !Number.isFinite(Number(autoOpenRegistrationHours))) {
      return res.status(400).json({ error: 'autoOpenRegistrationHours must be a number or null' });
    }

    // A free-text venue (no fieldId, just name/location) gets a minimal unlisted Field, exactly like
    // createGame/patchGame do for a one-off game. Game.fieldId is required, so without this the
    // group's future games would keep pointing (map pin, field link) at the old venue.
    let fieldId = requestedFieldId;
    const freeTextName = typeof fieldName === 'string' ? fieldName.trim() : '';
    if (typeof requestedFieldId !== 'undefined' && !requestedFieldId && freeTextName) {
      const createdField = await prisma.field.create({
        data: {
          name: sanitizeFreeText(freeTextName, FIELD_NAME_MAX_LENGTH),
          location: sanitizeFreeText((typeof fieldLocation === 'string' && fieldLocation.trim()) || freeTextName, FIELD_LOCATION_MAX_LENGTH),
          price: 0,
          rating: 0,
          available: false, // unlisted: reachable only through the series / its games
          type: 'OPEN',
        },
      });
      fieldId = createdField.id;
    }

    const data = {};
    if (typeof title === 'string') data.title = title;
    if (typeof time === 'string') data.time = String(time);
    if (typeof fieldId !== 'undefined') data.fieldId = fieldId || null;
    if (typeof fieldName === 'string') data.fieldName = fieldName;
    if (typeof fieldLocation === 'string') data.fieldLocation = fieldLocation;
    if (typeof price !== 'undefined' && !Number.isNaN(Number(price))) data.price = Number(price);
    if (typeof maxPlayers !== 'undefined') data.maxPlayers = Number(maxPlayers);
    if (hoursProvided) {
      data.autoOpenRegistrationHours = autoOpenRegistrationHours === null ? null : Number(autoOpenRegistrationHours);
      if (data.autoOpenRegistrationHours !== null) {
        data.registrationOpenDayOfWeek = null;
        data.registrationOpenTime = null;
      }
    }
    if (ruleProvided) {
      data.registrationOpenDayOfWeek = ruleDay;
      data.registrationOpenTime = ruleTime;
      if (ruleDay !== null) data.autoOpenRegistrationHours = null;
    }
    if (typeof description !== 'undefined') {
      // Same treatment createGame gives a game description: strip HTML, cap length.
      data.description = description === null ? null : sanitizeFreeText(String(description), DESCRIPTION_MAX_LENGTH);
    }
    if (typeof imageUrl !== 'undefined') data.imageUrl = imageUrl === null ? null : String(imageUrl);
    if (typeof duration !== 'undefined' && !Number.isNaN(Number(duration))) data.duration = Number(duration);
    if (typeof sport !== 'undefined') data.sport = sport;
    if (typeof isOpenToJoin !== 'undefined') data.isOpenToJoin = !!isOpenToJoin;
    if (typeof isFriendsOnly !== 'undefined') data.isFriendsOnly = !!isFriendsOnly;
    const friendsOnlyLinkPolicy = normalizeLinkPolicy(rawLinkPolicy);
    if (friendsOnlyLinkPolicy) data.friendsOnlyLinkPolicy = friendsOnlyLinkPolicy;
    if (typeof joinPolicy !== 'undefined') data.joinPolicy = joinPolicy === 'REQUIRES_APPROVAL' ? 'REQUIRES_APPROVAL' : 'INSTANT';
    if (typeof lotteryEnabled !== 'undefined') data.lotteryEnabled = !!lotteryEnabled;
    if (typeof organizerInLottery !== 'undefined') data.organizerInLottery = !!organizerInLottery;
    if (typeof teamSize !== 'undefined') data.teamSize = teamSize === null ? null : Number(teamSize);
    if (typeof welcomeMessage !== 'undefined') {
      // Same treatment createGame applies: strip HTML + cap length; blank means "no welcome message".
      const cleaned = welcomeMessage === null ? null : sanitizeFreeText(String(welcomeMessage), WELCOME_MESSAGE_MAX_LENGTH);
      data.welcomeMessage = cleaned && cleaned.trim() ? cleaned : null;
    }
    if (typeof membersOnlyPriority !== 'undefined') data.membersOnlyPriority = !!membersOnlyPriority;
    if (typeof guestRegistrationOpenHours !== 'undefined') {
      if (guestRegistrationOpenHours !== null && !isValidGuestOpenHours(Number(guestRegistrationOpenHours))) {
        return res.status(400).json({ error: 'guestRegistrationOpenHours must be a non-negative number or null' });
      }
      data.guestRegistrationOpenHours = guestRegistrationOpenHours === null ? null : Number(guestRegistrationOpenHours);
    }
    if (typeof guestPrice !== 'undefined') {
      if (guestPrice !== null && !(Number.isInteger(Number(guestPrice)) && Number(guestPrice) >= 0)) {
        return res.status(400).json({ error: 'guestPrice must be a non-negative integer or null' });
      }
      data.guestPrice = guestPrice === null ? null : Number(guestPrice);
    }
    for (const [key, raw] of [['guestWelcomeMessage', guestWelcomeMessage], ['guestDescription', guestDescription]]) {
      if (typeof raw === 'undefined') continue;
      const cleaned = raw === null ? null : sanitizeFreeText(String(raw), WELCOME_MESSAGE_MAX_LENGTH);
      data[key] = cleaned && cleaned.trim() ? cleaned : null;
    }
    // dayOfWeek intentionally blocked when updating existing weekly series (see above)

    // Game (seriesId, start) is unique, and only OPEN future games move below. A changed time can
    // land an OPEN game on a slot still held by a cancelled/completed occurrence of the same day.
    // Refuse before writing anything — the series row included — so series and games stay in sync.
    if (updateFutureGames && typeof time === 'string' && series.type === 'WEEKLY') {
      const openFuture = await prisma.game.findMany({
        where: { seriesId, start: { gte: new Date() }, status: 'OPEN' },
        select: { id: true, start: true },
      });
      const targetStarts = openFuture.map((g) => parseJerusalemTimeToUTC(formatJerusalemDate(g.start), String(time)));
      if (targetStarts.length) {
        const blocking = await prisma.game.findMany({
          where: { seriesId, start: { in: targetStarts }, id: { notIn: openFuture.map((g) => g.id) } },
          select: { start: true },
        });
        if (blocking.length) {
          return res.status(409).json({
            error: SERIES_SLOT_CONFLICT_MESSAGE,
            code: 'SERIES_SLOT_TAKEN',
            conflicts: blocking.map((g) => g.start.toISOString()),
          });
        }
      }
    }

    // Guests must never open before members (A <= B). Checked on the next occurrence, since
    // both windows are fixed offsets from the game start (the weekday rule only shifts with DST).
    const windowSeries = { ...series, ...data };
    if (windowSeries.membersOnlyPriority && isValidGuestOpenHours(windowSeries.guestRegistrationOpenHours)) {
      const next = await prisma.game.findFirst({
        where: { seriesId, start: { gte: new Date() }, status: 'OPEN' },
        orderBy: { start: 'asc' },
        select: { start: true },
      });
      const sampleStart = next ? next.start : new Date(Date.now() + 7 * 24 * 3600000);
      if (!isGuestWindowOrderValid(
        resolveSeriesRegistrationOpensAt(windowSeries, sampleStart),
        resolveGuestRegistrationOpensAt(windowSeries, sampleStart),
      )) {
        return res.status(400).json({
          error: 'Guest registration must not open before the members registration',
          code: 'GUEST_WINDOW_BEFORE_MEMBERS',
        });
      }
    }

    const updatedSeries = await prisma.gameSeries.update({
      where: { id: seriesId },
      data
    });

    if (!updateFutureGames) {
      return res.json({ series: updatedSeries });
    }

    // Update future games (>= now) linked to this series
    const now = new Date();
    // Only OPEN games: a cancelled game must stay closed (this update can set isOpenToJoin) and a
    // completed one is history.
    const futureGames = await prisma.game.findMany({
      where: { seriesId, start: { gte: now }, status: 'OPEN' }
    });

    const updates = [];
    for (const g of futureGames) {
      const gd = {};
      if (typeof title === 'string') gd.title = title;
      // Games store an empty description as '' (createGame does the same), never null.
      if (typeof description !== 'undefined') gd.description = data.description ?? '';
      if (typeof maxPlayers !== 'undefined') gd.maxPlayers = Number(maxPlayers);
      // Game.price is nullable and createGame stores a free game as null, so mirror that here.
      if (typeof data.price !== 'undefined') gd.price = data.price ? Math.round(data.price) : null;
      if (typeof duration !== 'undefined' && !Number.isNaN(Number(duration))) gd.duration = Number(duration);
      if (typeof fieldId !== 'undefined') {
        const newFieldId = fieldId || g.fieldId;
        gd.fieldId = newFieldId;
        // Game (unlike GameSeries) has no fieldName/fieldLocation columns of its own; the API/UI
        // derives display text from the joined Field via fieldId, but customLocation/customLat/customLng
        // (see Game model in schema.prisma) override that display when set (mobile game details prefers
        // customLocation over fieldLocation). Switching to a new field must clear the stale override,
        // otherwise future games keep showing the old spot's text even after fieldId changes.
        if (newFieldId !== g.fieldId) {
          gd.customLocation = null;
          gd.customLat = null;
          gd.customLng = null;
        }
      }
      // fieldName/fieldLocation are free-text edits to the series's own (denormalized) location text;
      // Game has nowhere to store "fieldName" but mirroring the location into customLocation keeps the
      // per-game display in sync since customLocation takes priority over the (unchanged) joined field.
      if (typeof fieldLocation === 'string' || typeof fieldName === 'string') {
        gd.customLocation = fieldLocation || fieldName || null;
      }
      // Time change for WEEKLY: keep the Jerusalem calendar date, replace HH:MM
      if (typeof time === 'string' && series.type === 'WEEKLY') {
        gd.start = parseJerusalemTimeToUTC(formatJerusalemDate(g.start), String(time));
      }

      // Recompute each future game's registration opening from the group's (updated) rule when
      // the rule itself changed, or when the game time moved under an existing rule. This is the
      // group-wide path only -- editing a single game (patchGame) never touches its siblings.
      const timeMoved = !!gd.start && seriesHasRegistrationRule(updatedSeries);
      if (ruleProvided || hoursProvided || timeMoved) {
        gd.registrationOpensAt = resolveSeriesRegistrationOpensAt(updatedSeries, gd.start || g.start);
      }
      const guestWindowChanged = ['membersOnlyPriority', 'guestRegistrationOpenHours'].some((k) => typeof data[k] !== 'undefined');
      if (guestWindowChanged || ruleProvided || hoursProvided || timeMoved) {
        gd.guestRegistrationOpensAt = resolveGuestRegistrationOpensAt(updatedSeries, gd.start || g.start);
      }
      for (const k of ['membersOnlyPriority', 'guestWelcomeMessage', 'guestDescription', 'guestPrice']) {
        if (typeof data[k] !== 'undefined') gd[k] = data[k];
      }
      if (typeof sport !== 'undefined') gd.sport = sport;
      if (typeof isOpenToJoin !== 'undefined') gd.isOpenToJoin = !!isOpenToJoin;
      if (typeof isFriendsOnly !== 'undefined') gd.isFriendsOnly = !!isFriendsOnly;
      if (friendsOnlyLinkPolicy) gd.friendsOnlyLinkPolicy = friendsOnlyLinkPolicy;
      if (typeof joinPolicy !== 'undefined') gd.joinPolicy = joinPolicy === 'REQUIRES_APPROVAL' ? 'REQUIRES_APPROVAL' : 'INSTANT';
      if (typeof lotteryEnabled !== 'undefined') gd.lotteryEnabled = !!lotteryEnabled;
      if (typeof organizerInLottery !== 'undefined') gd.organizerInLottery = !!organizerInLottery;
      if (typeof teamSize !== 'undefined') gd.teamSize = data.teamSize;
      if (typeof welcomeMessage !== 'undefined') gd.welcomeMessage = data.welcomeMessage;
      if (Object.keys(gd).length) {
        updates.push(prisma.game.update({ where: { id: g.id }, data: gd }));
      }
    }
    if (updates.length) {
      const updatedGames = await prisma.$transaction(updates);
      for (const g of updatedGames) gameScheduler.resyncGame(g);
    }

    return res.json({ series: updatedSeries, updatedGames: updates.length });
  } catch (e) {
    // Race with a concurrent write after the pre-check above.
    if (isSeriesSlotConflict(e)) return res.status(409).json({ error: SERIES_SLOT_CONFLICT_MESSAGE, code: 'SERIES_SLOT_TAKEN' });
    console.error('Series update error:', e);
    return res.status(500).json({ error: 'Failed to update series' });
  }
});

// Upload series/group image (organizer, manager, or admin)
router.post('/:seriesId/image', authenticateToken, handleSingleUpload(seriesImageUpload, 'image'), async (req, res) => {
  try {
    const { seriesId } = req.params;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const imageUrl = absoluteUrlFor(req, 'series', req.file.filename);
    await prisma.gameSeries.update({ where: { id: seriesId }, data: { imageUrl } });
    if (series.imageUrl) deleteUploadedFile(series.imageUrl);

    res.json({ imageUrl });
  } catch (e) {
    console.error('Series image upload error:', e);
    res.status(500).json({ error: 'Failed to upload series image' });
  }
});

// Remove series/group image (organizer, manager, or admin)
router.delete('/:seriesId/image', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    await prisma.gameSeries.update({ where: { id: seriesId }, data: { imageUrl: null } });
    if (series.imageUrl) deleteUploadedFile(series.imageUrl);

    res.json({ imageUrl: null });
  } catch (e) {
    console.error('Series image remove error:', e);
    res.status(500).json({ error: 'Failed to remove series image' });
  }
});

// Pending / declined join requests from outsiders of a friends-only group (managers only)
router.get('/:seriesId/join-requests', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    const rows = await prisma.seriesJoinRequest.findMany({
      where: { seriesId },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { id: true, name: true, imageUrl: true } } },
    });
    const toDTO = (r) => ({
      userId: r.userId,
      name: publicDisplayName(r.user?.name, 'משתמש'),
      avatar: r.user?.imageUrl || null,
      createdAt: r.createdAt.toISOString(),
    });
    return res.json({
      pending: rows.filter((r) => r.status === 'PENDING').map(toDTO),
      rejected: rows.filter((r) => r.status === 'REJECTED').map(toDTO),
    });
  } catch (e) {
    console.error('Series join requests error:', e);
    return res.status(500).json({ error: 'Failed to load join requests' });
  }
});

// Approve: the requester becomes a regular member. Membership never adds anyone to games, but
// members can join every game of the group (see utils/friendsOnlyAccess.getGameAccess).
router.post('/:seriesId/join-requests/:userId/approve', authenticateToken, async (req, res) => {
  try {
    const { seriesId, userId } = req.params;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    const request = await prisma.seriesJoinRequest.findUnique({
      where: { seriesId_userId: { seriesId, userId } },
    });
    if (!request) return res.status(404).json({ error: 'No join request found for this user' });

    await prisma.$transaction([
      prisma.seriesParticipant.upsert({
        where: { seriesId_userId: { seriesId, userId } },
        update: {},
        create: { seriesId, userId, role: 'MEMBER' },
      }),
      prisma.seriesJoinRequest.delete({ where: { id: request.id } }),
    ]);

    const c = notifCopy.seriesJoinDecision({ approved: true, groupName: seriesDisplayName(series) });
    notificationService.sendNotification(
      userId,
      'GAME_JOIN_APPROVED',
      c.title,
      c.body,
      { seriesId, link: `/series/${seriesId}`, ...notifCopy.enData(c) },
      req.io
    ).catch(err => console.error('[NOTIFICATIONS] Failed to notify series join approval', seriesId, err));

    return res.json({ ok: true });
  } catch (e) {
    console.error('Series approve join request error:', e);
    return res.status(500).json({ error: 'Failed to approve join request' });
  }
});

router.post('/:seriesId/join-requests/:userId/reject', authenticateToken, async (req, res) => {
  try {
    const { seriesId, userId } = req.params;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    const updated = await prisma.seriesJoinRequest.updateMany({
      where: { seriesId, userId, status: 'PENDING' },
      data: { status: 'REJECTED' },
    });
    if (updated.count === 0) return res.status(404).json({ error: 'No pending join request found for this user' });

    const c = notifCopy.seriesJoinDecision({ approved: false, groupName: seriesDisplayName(series) });
    notificationService.sendNotification(
      userId,
      'GAME_JOIN_REJECTED',
      c.title,
      c.body,
      { seriesId, link: `/series/${seriesId}`, ...notifCopy.enData(c) },
      req.io
    ).catch(err => console.error('[NOTIFICATIONS] Failed to notify series join rejection', seriesId, err));

    return res.json({ ok: true });
  } catch (e) {
    console.error('Series reject join request error:', e);
    return res.status(500).json({ error: 'Failed to reject join request' });
  }
});

// Add existing users as series members (organizer / manager)
router.post('/:seriesId/members', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    const rawIds = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    const userIds = [...new Set(rawIds.filter((id) => typeof id === 'string' && id && id !== series.organizerId))];
    if (!userIds.length) return res.status(400).json({ error: 'userIds required' });

    const existingUsers = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true },
    });
    const blockedIds = new Set(await getBlockedEitherWayIds(req.user.id));
    const validIds = existingUsers
      .map((u) => u.id)
      .filter((id) => id !== req.user.id && !blockedIds.has(id));

    // Create (not upsert) per row so only rows this request actually inserted are counted and notified;
    // a concurrent duplicate request hits the unique constraint (P2002) and is skipped.
    const newIds = [];
    for (const userId of validIds) {
      try {
        await prisma.seriesParticipant.create({ data: { seriesId, userId, role: 'MEMBER' } });
        newIds.push(userId);
      } catch (err) {
        if (err?.code !== 'P2002') throw err;
      }
    }

    const adderName = publicDisplayName(req.user.name, null);
    const c = notifCopy.seriesMemberAdded({ name: adderName, groupName: seriesDisplayName(series) });
    for (const userId of newIds) {
      notificationService.sendNotification(
        userId,
        'GAME_INVITATION',
        c.title,
        c.body,
        { seriesId, link: `/series/${seriesId}`, ...notifCopy.enData(c) },
        req.io
      ).catch(err => console.error('[NOTIFICATIONS] Failed to notify series member add', seriesId, err));
    }

    return res.json({ ok: true, added: newIds.length });
  } catch (e) {
    console.error('Series add members error:', e);
    return res.status(500).json({ error: 'Failed to add members' });
  }
});

// Set a member's series role (organizer, a MANAGER participant, or admin). role: MANAGER | MEMBER
router.patch('/:seriesId/members/:userId', authenticateToken, async (req, res) => {
  try {
    const { seriesId, userId } = req.params;
    const role = String(req.body?.role || '').toUpperCase();
    if (role !== 'MANAGER' && role !== 'MEMBER') {
      return res.status(400).json({ error: 'role must be MANAGER or MEMBER' });
    }

    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!(await canManageSeries(series, req.user))) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    if (userId === series.organizerId) {
      return res.status(400).json({ error: 'Cannot change the organizer role this way' });
    }

    await prisma.seriesParticipant.upsert({
      where: { seriesId_userId: { seriesId, userId } },
      update: { role },
      create: { seriesId, userId, role },
    });

    return res.json({ ok: true, userId, role });
  } catch (e) {
    console.error('Series member role error:', e);
    return res.status(500).json({ error: 'Failed to update member role' });
  }
});

// Delete a series:
// - Delete all future games for this series (>= now)
// - Detach past games (set seriesId=null) to keep history
// - Remove subscribers
// - Delete the series record
// Delete a series with strategy (POST to avoid body stripping in some envs)
router.post('/:seriesId/delete', authenticateToken, async (req, res) => {
  try {
    const { seriesId } = req.params;
    const { strategy = 'DELETE_ALL', gameIdsToDelete = [] } = req.body || {};
    // strategy: 'DELETE_ALL' | 'KEEP_GAMES' | 'SELECTIVE'

    const series = await prisma.gameSeries.findUnique({ where: { id: seriesId } });
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const isAdmin = !!req.user?.isAdmin;
    if (series.organizerId !== req.user.id && !isAdmin) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    const now = new Date();

    // Fetch future games to decide what to do
    const futureGames = await prisma.game.findMany({
      where: { seriesId, start: { gte: now } },
      select: { id: true, status: true }
    });
    const futureIds = futureGames.map(g => g.id);
    // Cancelled games are hidden from the group page's game list, so a SELECTIVE request can never
    // name them; they're dead events, so delete them rather than detaching them as orphans.
    const cancelledIds = new Set(futureGames.filter(g => g.status === 'CANCELLED').map(g => g.id));

    let idsToDelete = [];
    let idsToDetach = [];

    if (strategy === 'DELETE_ALL') {
      idsToDelete = futureIds;
    } else if (strategy === 'KEEP_GAMES') {
      idsToDetach = futureIds;
    } else if (strategy === 'SELECTIVE') {
      // Only delete explicit IDs, detach the rest of future
      idsToDelete = futureIds.filter(id => gameIdsToDelete.includes(id) || cancelledIds.has(id));
      idsToDetach = futureIds.filter(id => !idsToDelete.includes(id));
    } else {
      // Fallback default
      idsToDelete = futureIds;
    }

    const ops = [];
    let removedChatMembers = [];

    // 1. Delete Targets
    if (idsToDelete.length > 0) {
      removedChatMembers = await prisma.chatParticipant.findMany({
        where: { chatId: { in: idsToDelete } },
        select: { userId: true, chatId: true },
      });
      // Cascade delete dependencies manually
      ops.push(prisma.participation.deleteMany({ where: { gameId: { in: idsToDelete } } }));
      ops.push(prisma.gameRole.deleteMany({ where: { gameId: { in: idsToDelete } } }));
      ops.push(prisma.team.deleteMany({ where: { gameId: { in: idsToDelete } } }));
      // Chat cleanup
      ops.push(prisma.chatParticipant.deleteMany({ where: { chatId: { in: idsToDelete } } }));
      ops.push(prisma.chatRoom.deleteMany({ where: { id: { in: idsToDelete } } }));
      // Games
      ops.push(prisma.game.deleteMany({ where: { id: { in: idsToDelete } } }));
    }

    // 2. Detach Targets (Future)
    if (idsToDetach.length > 0) {
      ops.push(prisma.game.updateMany({ where: { id: { in: idsToDetach } }, data: { seriesId: null } }));
    }

    // 3. Detach Past Games (Always detach, never delete history automatically here)
    ops.push(prisma.game.updateMany({ where: { seriesId, start: { lt: now } }, data: { seriesId: null } }));

    // 4. Series Cleanup
    ops.push(prisma.seriesParticipant.deleteMany({ where: { seriesId } }));
    ops.push(prisma.gameSeries.delete({ where: { id: seriesId } }));

    await prisma.$transaction(ops);

    if (idsToDelete.length > 0) {
      const io = req.io;
      if (io) {
        io.emit('game:deleted', { gameIds: idsToDelete });
        leaveChatMemberships(io, removedChatMembers);
      }
    }

    // Always emit series deleted as the Series object itself is gone
    const io = req.io;
    if (io) {
      io.emit('series:deleted', { seriesId });

      // HEIR PROMOTION: Broadcast the upcoming detached games
      if (idsToDetach.length > 0) {
        try {
          const heir = await stripHiddenPhotoUrlsFromEmbeddedFields(prisma, await prisma.game.findFirst({
            where: {
              id: { in: idsToDetach },
              start: { gt: new Date() }
            },
            orderBy: { start: 'asc' },
            include: {
              field: true,
              participants: {
                include: { user: true, guest: guestNameInclude }
              },
              teams: true,
              roles: { include: { user: true } }
            }
          }));

          // Friends-only games stay off the public socket (roster and location). A public heir
          // goes to its city room as a viewer-agnostic payload, same as game creation.
          if (heir && !isGameFriendsOnlyNow(heir) && heir.field?.city) {
            io.to(`city_${heir.field.city}`).emit(
              'game:created',
              mapGameForBroadcast(heir, undefined, { anonymous: true }),
            );
          }
        } catch (heirErr) {
          console.error("Failed to promote heir game (series delete)", heirErr);
        }
      }
    }

    return res.json({ ok: true, deletedGames: idsToDelete.length, detachedGames: idsToDetach.length });
  } catch (e) {
    console.error('Series delete error:', e);
    return res.status(500).json({ error: 'Failed to delete series' });
  }
});

module.exports = router;
module.exports.mapGameForClient = mapGameForClient;


