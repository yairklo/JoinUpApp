// Aggregates the lightweight "badge" counters shown on the global Navbar/Tab bar
// (pending friend requests + unread chat *rooms*) and keeps them live via sockets.
// Kept separate from NotificationService (DB-persisted notification feed) since these
// counters are derived/ephemeral — always recomputed from source-of-truth rows.

// Recipients per query in a fan-out, so a huge room cannot build one enormous statement.
const COUNTER_CHUNK = 500;

/**
 * Pending friend requests per user. Requests from someone blocked (either way) exist only for
 * their sender, so they are never counted. Users with none are absent from the map.
 */
async function getPendingFriendRequestCounts(prisma, userIds) {
  const rows = await prisma.$queryRaw`
    SELECT r."receiverId" AS "userId", COUNT(*)::int AS count
    FROM "FriendRequest" r
    WHERE r."receiverId" = ANY(${userIds}::text[])
      AND r.status = 'PENDING'
      AND NOT EXISTS (
        SELECT 1 FROM "UserBlock" b
        WHERE (b."blockerId" = r."receiverId" AND b."blockedId" = r."requesterId")
           OR (b."blockerId" = r."requesterId" AND b."blockedId" = r."receiverId")
      )
    GROUP BY r."receiverId"
  `;
  return new Map(rows.map((r) => [r.userId, r.count]));
}

/**
 * Unread messages per room for each user: messages newer than that user's own read position
 * (`ChatParticipant.lastReadAt`, or when they joined). `Message.status` is a receipt shared by the
 * whole room, so counting from it cleared everybody's badge once one member read a group chat.
 * Own, moderated and blocked-sender messages never count.
 * @returns {Promise<{ userId: string, chatId: string, count: number }[]>}
 */
async function getUnreadByRoom(prisma, userIds) {
  return prisma.$queryRaw`
    SELECT p."userId", p."chatId", COUNT(*)::int AS count
    FROM "ChatParticipant" p
    JOIN "Message" m
      ON m."chatRoomId" = p."chatId"
     AND m."createdAt" > COALESCE(p."lastReadAt", p."joinedAt")
    WHERE p."userId" = ANY(${userIds}::text[])
      AND m."userId" <> p."userId"
      AND m.status <> 'blocked'
      AND NOT EXISTS (
        SELECT 1 FROM "UserBlock" b
        WHERE b."blockerId" = p."userId" AND b."blockedId" = m."userId"
      )
    GROUP BY p."userId", p."chatId"
  `;
}

/** Counters for many users in two queries, whatever the number of users. */
async function getCountersForUsers(prisma, userIds) {
  const ids = [...new Set(userIds.filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const [requests, unread] = await Promise.all([
    getPendingFriendRequestCounts(prisma, ids),
    getUnreadByRoom(prisma, ids),
  ]);
  // The chat tab badge is the number of rooms with unread messages, not the message total.
  const rooms = new Map();
  for (const row of unread) rooms.set(row.userId, (rooms.get(row.userId) || 0) + 1);
  return new Map(ids.map((id) => [id, {
    friendRequests: requests.get(id) || 0,
    unreadMessages: rooms.get(id) || 0,
  }]));
}

async function getCounters(prisma, userId) {
  return (await getCountersForUsers(prisma, [userId])).get(String(userId));
}

// Fire-and-forget: recompute these users' counters and push them to their personal
// socket rooms. Never throws — safe to call without awaiting from any route/handler.
async function broadcastCountersToMany(io, prisma, userIds) {
  if (!io || !userIds?.length) return;
  try {
    for (let i = 0; i < userIds.length; i += COUNTER_CHUNK) {
      const counters = await getCountersForUsers(prisma, userIds.slice(i, i + COUNTER_CHUNK));
      for (const [userId, value] of counters) io.to(`user_${userId}`).emit('countersUpdated', value);
    }
  } catch (error) {
    console.error('[COUNTERS] Failed to broadcast counters', error);
  }
}

async function broadcastCounters(io, prisma, userId) {
  if (!userId) return;
  await broadcastCountersToMany(io, prisma, [userId]);
}

/**
 * Move a user's read position to the newest message of the room. The position is a message
 * timestamp, not "now", so clock skew between API and DB cannot hide a message. Never moves back.
 */
async function markRoomRead(prisma, userId, chatId) {
  const newest = await prisma.message.findFirst({
    where: { chatRoomId: chatId },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (!newest) return;
  await prisma.chatParticipant.updateMany({
    where: { userId, chatId, OR: [{ lastReadAt: null }, { lastReadAt: { lt: newest.createdAt } }] },
    data: { lastReadAt: newest.createdAt },
  });
}

module.exports = {
  getUnreadByRoom,
  getCounters,
  getCountersForUsers,
  broadcastCounters,
  broadcastCountersToMany,
  markRoomRead,
};
