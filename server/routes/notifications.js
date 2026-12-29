const express = require('express');
const router = express.Router();
const { NotificationService } = require('../services/notificationService');
const { prisma } = require('../lib/prisma');
const gameScheduler = require('../services/gameScheduler');
const { authenticateToken } = require('../utils/auth');
const { sanitizeSettingsUpdate, sanitizeMuteInput } = require('../utils/notificationPrefs');

const notificationService = new NotificationService(prisma);

// GET /api/notifications - Get all notifications for current user
router.get('/', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

        const [notifications, unreadCount] = await Promise.all([
            notificationService.getNotifications(userId, limit, offset),
            notificationService.getUnreadCount(userId)
        ]);

        res.json({
            notifications,
            unreadCount,
            hasMore: notifications.length === limit
        });
    } catch (error) {
        console.error('[API] Failed to fetch notifications:', error);
        res.status(500).json({ error: 'Failed to fetch notifications' });
    }
});

// GET /api/notifications/unread-count - Get unread count
router.get('/unread-count', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const count = await notificationService.getUnreadCount(userId);
        res.json({ count });
    } catch (error) {
        console.error('[API] Failed to get unread count:', error);
        res.status(500).json({ error: 'Failed to get unread count' });
    }
});

// POST /api/notifications/:id/read - Mark notification as read
router.post('/:id/read', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const notificationId = req.params.id;

        await notificationService.markAsRead(notificationId, userId);
        res.json({ success: true });
    } catch (error) {
        console.error('[API] Failed to mark notification as read:', error);
        res.status(500).json({ error: 'Failed to mark notification as read' });
    }
});

// POST /api/notifications/read-all - Mark all notifications as read
router.post('/read-all', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        await notificationService.markAllAsRead(userId);
        res.json({ success: true });
    } catch (error) {
        console.error('[API] Failed to mark all as read:', error);
        res.status(500).json({ error: 'Failed to mark all as read' });
    }
});

// POST /api/notifications/register-device - Register an Expo push token (mobile) or FCM token (web)
router.post('/register-device', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { expoPushToken, fcmToken, deviceType, deviceName, locale } = req.body;

        if (!expoPushToken && !fcmToken) {
            return res.status(400).json({ error: 'expoPushToken or fcmToken is required' });
        }

        const device = await notificationService.registerDevice(
            userId,
            { expoPushToken, fcmToken },
            deviceType || 'web',
            deviceName,
            locale
        );

        res.json({ success: true, device });
    } catch (error) {
        console.error('[API] Failed to register device:', error);
        res.status(500).json({ error: 'Failed to register device' });
    }
});

// DELETE /api/notifications/device/:token - Remove device by its Expo or FCM token
router.delete('/device/:token', authenticateToken, async (req, res) => {
    try {
        const token = req.params.token;
        const isExpo = token.startsWith('ExponentPushToken') || token.startsWith('ExpoPushToken');
        await notificationService.removeDevice(req.user.id, isExpo ? { expoPushToken: token } : { fcmToken: token });
        res.json({ success: true });
    } catch (error) {
        console.error('[API] Failed to remove device:', error);
        res.status(500).json({ error: 'Failed to remove device' });
    }
});

// GET /api/notifications/settings - Get notification settings
router.get('/settings', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const settings = await notificationService.getSettings(userId);
        res.json(settings);
    } catch (error) {
        console.error('[API] Failed to get settings:', error);
        res.status(500).json({ error: 'Failed to get settings' });
    }
});

// PUT /api/notifications/settings - Partial update of notification preferences.
// Unknown keys are ignored (client version skew); invalid values for known keys -> 400.
router.put('/settings', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { data, errors } = sanitizeSettingsUpdate(req.body);
        if (errors.length) {
            return res.status(400).json({ error: 'Invalid notification settings', details: errors });
        }
        const settings = await notificationService.updateSettings(userId, data);
        // Lead, and the two on/off switches, change which reminder moments exist (the planner
        // ignores users with both switches off and uses each user's own lead).
        if (data.gameReminderLeadMinutes !== undefined
            || data.gameRemindersEnabled !== undefined
            || data.gameRemindersInApp !== undefined) gameScheduler.nudgeReminders();
        res.json(settings);
    } catch (error) {
        console.error('[API] Failed to update settings:', error);
        res.status(500).json({ error: 'Failed to update settings' });
    }
});

const SNOOZE_HOURS = [1, 2, 4, 8, 24];

// POST /api/notifications/settings/snooze - { hours: 1|2|4|8|24 } pauses push; { hours: null } resumes
router.post('/settings/snooze', authenticateToken, async (req, res) => {
    try {
        const hours = req.body?.hours ?? null;
        if (hours !== null && !SNOOZE_HOURS.includes(hours)) {
            return res.status(400).json({ error: `hours must be one of ${SNOOZE_HOURS.join(', ')} or null` });
        }
        const snoozeUntil = hours === null ? null : new Date(Date.now() + hours * 3600000);
        const settings = await notificationService.updateSettings(req.user.id, { snoozeUntil });
        res.json(settings);
    } catch (error) {
        console.error('[API] Failed to snooze notifications:', error);
        res.status(500).json({ error: 'Failed to snooze notifications' });
    }
});

// GET /api/notifications/mutes - Active mutes with display labels
router.get('/mutes', authenticateToken, async (req, res) => {
    try {
        res.json(await notificationService.listMutes(req.user.id));
    } catch (error) {
        console.error('[API] Failed to list mutes:', error);
        res.status(500).json({ error: 'Failed to list mutes' });
    }
});

async function muteTargetExists(targetType, targetId) {
    if (targetType === 'USER') return !!(await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } }));
    if (targetType === 'SERIES') return !!(await prisma.gameSeries.findUnique({ where: { id: targetId }, select: { id: true } }));
    if (targetType === 'GAME') return !!(await prisma.game.findUnique({ where: { id: targetId }, select: { id: true } }));
    return false;
}

// POST /api/notifications/mutes - { targetType: USER|SERIES|GAME, targetId, durationHours? | until? }
router.post('/mutes', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { data, errors } = sanitizeMuteInput(req.body);
        if (errors.length) return res.status(400).json({ error: 'Invalid mute', details: errors });
        if (data.targetType === 'USER' && data.targetId === userId) {
            return res.status(400).json({ error: 'You cannot mute yourself' });
        }
        if (!(await muteTargetExists(data.targetType, data.targetId))) {
            return res.status(404).json({ error: 'Mute target not found' });
        }
        const mutes = await notificationService.addMute(userId, data);
        res.status(201).json(mutes);
    } catch (error) {
        console.error('[API] Failed to add mute:', error);
        res.status(500).json({ error: 'Failed to add mute' });
    }
});

// DELETE /api/notifications/mutes/:targetType/:targetId - Unmute (idempotent)
router.delete('/mutes/:targetType/:targetId', authenticateToken, async (req, res) => {
    try {
        const { targetType, targetId } = req.params;
        if (!['USER', 'SERIES', 'GAME'].includes(targetType)) {
            return res.status(400).json({ error: 'Invalid targetType' });
        }
        res.json(await notificationService.removeMute(req.user.id, targetType, targetId));
    } catch (error) {
        console.error('[API] Failed to remove mute:', error);
        res.status(500).json({ error: 'Failed to remove mute' });
    }
});

module.exports = router;
