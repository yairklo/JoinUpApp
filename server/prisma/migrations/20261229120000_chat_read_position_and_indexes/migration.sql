-- Foreign keys that were only reachable by a full table scan: the unique indexes on these tables
-- start with a different column.
CREATE INDEX IF NOT EXISTS "ChatParticipant_chatId_idx" ON "ChatParticipant"("chatId");
CREATE INDEX IF NOT EXISTS "Reaction_messageId_idx" ON "Reaction"("messageId");
CREATE INDEX IF NOT EXISTS "FriendRequest_receiverId_status_idx" ON "FriendRequest"("receiverId", "status");
CREATE INDEX IF NOT EXISTS "SeriesParticipant_userId_idx" ON "SeriesParticipant"("userId");

-- Unread badges move from the shared Message.status to each participant's own lastReadAt, which
-- nothing has written until now. Start everyone at the newest message already marked read for them,
-- so the switch does not light up old conversations. No such message leaves NULL (= since joinedAt).
UPDATE "ChatParticipant" p
SET "lastReadAt" = r.newest
FROM (
  SELECT cp.id, MAX(m."createdAt") AS newest
  FROM "ChatParticipant" cp
  JOIN "Message" m
    ON m."chatRoomId" = cp."chatId" AND m."userId" <> cp."userId" AND m.status = 'read'
  GROUP BY cp.id
) r
WHERE r.id = p.id AND p."lastReadAt" IS NULL;
