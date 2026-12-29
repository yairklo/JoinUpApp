const express = require('express');
const { authenticateToken } = require('../utils/auth');
const { checkChatPermission } = require('../utils/chatAuth');
const { prisma } = require('../lib/prisma');
const { mapUserToSender } = require('../utils/chatMappers');
const { publicDisplayName } = require('../utils/publicName');
const { getBlockedByMe, getPrivateChatBlock, ephemeralCuid } = require('../utils/blocks');
const { MAX_MESSAGE_LENGTH, validateMessageText, sendRateLimiter, assessOutgoingMessage } = require('../services/chatSafety');
const { moderator } = require('../moderationInstance');
const router = express.Router();

// GET /api/messages?roomId=abc&limit=100[&before=<message id>]
// `before` pages backwards: the newest `limit` messages older than that one.
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { roomId, limit, before } = req.query;
    if (!roomId) return res.status(400).json({ error: 'roomId is required' });

    // Security Check
    const isAllowed = await checkChatPermission(req.user.id, roomId);
    if (!isAllowed) {
      return res.status(403).json({ error: 'Access denied: You are not a participant of this chat' });
    }

    const take = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    let olderThan = {};
    if (before) {
      const anchor = await prisma.message.findFirst({
        where: { id: String(before), chatRoomId: String(roomId) },
        select: { id: true, createdAt: true },
      });
      if (!anchor) return res.status(400).json({ error: 'Unknown message' });
      olderThan = { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] };
    }
    // Fetch the newest `take` messages, then flip back to chronological order for clients.
    // Ordering asc + take returned the OLDEST messages, hiding recent ones in busy rooms.
    const newestFirst = await prisma.message.findMany({
      where: {
        chatRoomId: String(roomId),
        AND: [{ OR: [{ status: { not: 'blocked' } }, { userId: req.user.id }] }, olderThan],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include: {
        user: { select: { id: true, name: true, imageUrl: true } },
        replyTo: {
          include: {
            user: { select: { id: true, name: true, imageUrl: true } }
          }
        },
        reactions: true
      }
    });
    const rawItems = newestFirst.reverse();

    const blockedByMe = new Set(await getBlockedByMe(req.user.id));
    const items = rawItems.filter(m =>
      (m.status !== 'blocked' || m.userId === req.user.id) &&
      !(m.userId && blockedByMe.has(m.userId))
    );

    const mappedItems = items.map(m => {
      // Aggregate reactions
      const reactions = {};
      if (m.reactions) {
        for (const r of m.reactions) {
          if (!reactions[r.emoji]) {
            reactions[r.emoji] = { emoji: r.emoji, count: 0, userIds: [] };
          }
          reactions[r.emoji].count += 1;
          reactions[r.emoji].userIds.push(r.userId);
        }
      }

      return {
        id: m.id,
        text: m.text,
        roomId: m.chatRoomId, // Map back to roomId for client compatibility
        userId: m.userId || null,
        ts: m.createdAt,
        senderName: publicDisplayName(m.user?.name, null) || undefined,
        sender: mapUserToSender(m.user),
        replyTo: m.replyTo && !(m.replyTo.status === 'blocked' && m.replyTo.userId !== req.user.id) ? {
          id: m.replyTo.id,
          text: m.replyTo.text,
          userId: m.replyTo.userId,
          senderName: publicDisplayName(m.replyTo.user?.name, null) || "User",
          sender: mapUserToSender(m.replyTo.user)
        } : undefined,
        reactions: reactions,
        status: m.status,
        isEdited: m.isEdited,
        isDeleted: m.isDeleted
      };
    });

    res.json(mappedItems);
  } catch (e) {
    console.error('Get messages error:', e);
    res.status(500).json({ error: 'Failed to get messages' });
  }
});

// POST /api/messages  { roomId, text }
async function send(req, res) {
  try {
    const { roomId, text } = req.body || {};
    if (!roomId || !text) return res.status(400).json({ error: 'roomId and text are required' });
    const textError = validateMessageText(text);
    if (textError) {
      return res.status(400).json({ error: textError === 'MESSAGE_TOO_LONG' ? `Message is too long (max ${MAX_MESSAGE_LENGTH} characters)` : 'Message is empty', code: textError });
    }
    if (!(await sendRateLimiter.allow(req.user.id))) {
      return res.status(429).json({ error: 'You are sending messages too fast', code: 'RATE_LIMITED' });
    }

    const isAllowed = await checkChatPermission(req.user.id, String(roomId));
    if (!isAllowed) {
      return res.status(403).json({ error: 'Access denied: You are not a participant of this chat' });
    }

    // Same outcomes as the socket send path. A block-specific code would tell the
    // sender they were blocked. The message is never stored or delivered either way.
    let block;
    try {
      block = await getPrivateChatBlock(req.user.id, String(roomId));
    } catch (e) {
      console.error('[blocks] private chat block check failed:', e.message);
      return res.status(500).json({ error: 'Failed to create message' });
    }
    if (block && !block.senderIsBlocked) {
      // The sender blocked the other person: a plain, non-retryable refusal (old app builds
      // retry 5xx/retryable errors in a loop). No block-specific code.
      return res.status(403).json({ error: 'Could not send message', code: 'SEND_FAILED' });
    }

    const sender = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, birthDate: true, gender: true },
    });
    // Same minor-protection policy as the socket path; throws (-> 500, not delivered) if recipients can't be resolved.
    const { status } = await assessOutgoingMessage({
      moderator,
      sender: sender || { id: req.user.id },
      roomId: String(roomId),
      text,
      onFlagged: () => require('../services/gameScheduler').triggerReviewQueue(),
    });

    if (block && block.senderIsBlocked && status !== 'blocked') {
      // Moderation ran (and recorded anything it flagged) exactly as for an unblocked sender;
      // otherwise answer like an ordinary send. Nothing is stored or delivered.
      return res.status(201).json({
        id: ephemeralCuid(),
        roomId: String(roomId),
        text: String(text),
        userId: req.user.id,
        ts: new Date().toISOString(),
        status: 'sent',
      });
    }

    const saved = await prisma.message.create({
      data: {
        chatRoomId: String(roomId),
        text: String(text),
        userId: req.user.id,
        status,
      },
    });
    res.status(201).json({ id: saved.id, roomId: saved.chatRoomId, text: saved.text, userId: saved.userId, ts: saved.createdAt, status: saved.status });
  } catch (e) {
    console.error('Create message error:', e);
    res.status(500).json({ error: 'Failed to create message' });
  }
}
router.post('/', authenticateToken, send);

// A sender can delete a message right after sending it; keep it reportable for a while.
const DELETED_REPORT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const REPORT_REASONS = new Set(['OFFENSIVE', 'HARASSMENT', 'SPAM', 'INAPPROPRIATE', 'OTHER']);

// POST /api/messages/:id/report  { reason, details? }
// A participant reports another user's chat message. The report lands in the same
// FlaggedMessage queue the admin moderation page already works (dismiss / remove / ban).
router.post('/:id/report', authenticateToken, async (req, res) => {
  try {
    const reporterId = String(req.user.id);
    const rawReason = String((req.body && req.body.reason) || 'OFFENSIVE').toUpperCase();
    const reason = REPORT_REASONS.has(rawReason) ? rawReason : 'OTHER';
    const details = req.body && req.body.details ? String(req.body.details).slice(0, 500) : null;

    const message = await prisma.message.findUnique({
      where: { id: String(req.params.id) },
      select: { id: true, text: true, userId: true, chatRoomId: true, isDeleted: true, deletedText: true, deletedAt: true },
    });
    if (!message) return res.status(404).json({ error: 'Message not found' });

    const isAllowed = await checkChatPermission(reporterId, message.chatRoomId);
    if (!isAllowed) {
      return res.status(403).json({ error: 'Access denied: You are not a participant of this chat' });
    }
    if (!message.userId || message.userId === reporterId) {
      return res.status(400).json({ error: 'You cannot report this message' });
    }
    // Deleted messages stay reportable for a week (the original text is kept server-side).
    const reportedText = message.isDeleted ? message.deletedText : message.text;
    if (message.isDeleted && (
      !reportedText ||
      !message.deletedAt ||
      Date.now() - message.deletedAt.getTime() > DELETED_REPORT_WINDOW_MS
    )) {
      return res.status(400).json({ error: 'Message was already removed' });
    }

    // One open report per reporter per message - repeated taps shouldn't flood the queue.
    const existing = await prisma.flaggedMessage.findFirst({
      where: {
        messageId: message.id,
        status: 'PENDING_REVIEW',
        aiTriggers: { path: ['reporterId'], equals: reporterId },
      },
      select: { id: true },
    });
    if (existing) return res.status(200).json({ ok: true, alreadyReported: true });

    await prisma.flaggedMessage.create({
      data: {
        messageId: message.id,
        content: reportedText,
        userId: message.userId,
        status: 'PENDING_REVIEW',
        aiTriggers: {
          source: 'user_report',
          messageDeleted: message.isDeleted,
          reason,
          details,
          reporterId,
          roomId: message.chatRoomId,
        },
      },
    });
    res.status(201).json({ ok: true });
  } catch (e) {
    console.error('Report message error:', e);
    res.status(500).json({ error: 'Failed to report message' });
  }
});

module.exports = router;



module.exports.operations = { send };
