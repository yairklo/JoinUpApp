const { prisma } = require('../lib/prisma');
const { getAgeInJerusalem, ADULT_AGE } = require('../shared/ageGate');

const CO_PLAYED_DAYS = 180;
// Extra candidates, because the age rule below runs after the query.
const OVERFETCH = 4;

const isMinor = (birthDate) => {
  const age = getAgeInJerusalem(birthDate);
  return age !== null && age < ADULT_AGE;
};

/**
 * "People you may know": friends of friends and people from the viewer's recent games, strongest
 * connection first. Strangers are never listed, so this cannot be used to browse the user table.
 * Adults are not shown minors, and minors are only shown other minors.
 */
async function suggestPeople(viewerId, take) {
  const since = new Date(Date.now() - CO_PLAYED_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw`
    WITH mine AS (
      SELECT CASE WHEN "userAId" = ${viewerId} THEN "userBId" ELSE "userAId" END AS id
      FROM "Friendship" WHERE "userAId" = ${viewerId} OR "userBId" = ${viewerId}
    ),
    linked AS (
      SELECT f."userBId" AS id, 'f' || m.id AS via FROM "Friendship" f JOIN mine m ON f."userAId" = m.id
      UNION ALL
      SELECT f."userAId", 'f' || m.id FROM "Friendship" f JOIN mine m ON f."userBId" = m.id
      UNION ALL
      SELECT other."userId", 'g' || g.id
      FROM "Participation" me
      JOIN "Game" g ON g.id = me."gameId" AND g.start >= ${since} AND g.status <> 'CANCELLED'
      JOIN "Participation" other ON other."gameId" = g.id AND other.status = 'CONFIRMED'
      WHERE me."userId" = ${viewerId} AND me.status = 'CONFIRMED' AND other."userId" IS NOT NULL
    )
    SELECT l.id, COUNT(DISTINCT l.via)::int AS strength
    FROM linked l
    WHERE l.id <> ${viewerId}
      AND NOT EXISTS (SELECT 1 FROM mine WHERE mine.id = l.id)
      AND NOT EXISTS (
        SELECT 1 FROM "UserBlock" b
        WHERE (b."blockerId" = ${viewerId} AND b."blockedId" = l.id)
           OR (b."blockerId" = l.id AND b."blockedId" = ${viewerId})
      )
      AND NOT EXISTS (
        SELECT 1 FROM "FriendRequest" r
        WHERE r.status = 'PENDING'
          AND ((r."requesterId" = ${viewerId} AND r."receiverId" = l.id)
            OR (r."requesterId" = l.id AND r."receiverId" = ${viewerId}))
      )
    GROUP BY l.id
    ORDER BY strength DESC, l.id
    LIMIT ${take * OVERFETCH}
  `;
  if (!rows.length) return [];

  const users = await prisma.user.findMany({
    where: { id: { in: [viewerId, ...rows.map((r) => r.id)] }, deletedAt: null },
    select: { id: true, name: true, imageUrl: true, city: true, birthDate: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  const viewerIsMinor = isMinor(byId.get(viewerId)?.birthDate);
  return rows
    .map((r) => byId.get(r.id))
    .filter((u) => u && isMinor(u.birthDate) === viewerIsMinor)
    .slice(0, take);
}

module.exports = { suggestPeople };
