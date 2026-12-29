const cron = require('node-cron');
const { NotificationService } = require('../services/notificationService');
const { prisma } = require('../lib/prisma');
const notificationService = new NotificationService(prisma);

/**
 * Cleanup Worker
 * Deletes notifications older than 30 days to maintain database performance
 */
async function cleanupOldNotifications() {
    console.log('[CLEANUP_WORKER] Starting notification cleanup...');

    try {
        const deletedCount = await notificationService.cleanupOldNotifications(30);
        console.log(`[CLEANUP_WORKER] Deleted ${deletedCount} old notifications`);
    } catch (error) {
        console.error('[CLEANUP_WORKER] Error:', error);
    }
}

// Idempotency receipts only matter while a client may still retry the same request.
const RECEIPT_RETENTION_DAYS = 7;

async function cleanupOldReceipts() {
    const cutoff = new Date(Date.now() - RECEIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const { count } = await prisma.rosterReceipt.deleteMany({ where: { createdAt: { lt: cutoff } } });
    console.log(`[CLEANUP_WORKER] Deleted ${count} old idempotency receipts`);
}

/**
 * Start the Cron job
 * Runs daily at 3:00 AM
 */
let cleanupTask = null;

function startCleanupWorker() {
    if (cleanupTask) return; // idempotent: leader re-acquisition must not stack cron jobs
    // Run daily at 3:00 AM: 0 3 * * *
    cleanupTask = cron.schedule('0 3 * * *', () => {
        cleanupOldNotifications().catch(err => {
            console.error('[CLEANUP_WORKER] Cron execution failed:', err);
        });
        cleanupOldReceipts().catch(err => {
            console.error('[CLEANUP_WORKER] Receipt cleanup failed:', err);
        });
    }, { timezone: 'Asia/Jerusalem' }); // 03:00 Israel time, not the host's (UTC) clock

    console.log('[CLEANUP_WORKER] Scheduled to run daily at 3:00 AM');
}

/** Stop the cron (job leadership lost / shutdown). */
function stopCleanupWorker() {
    if (!cleanupTask) return;
    try { cleanupTask.stop(); } catch (_) { /* already stopped */ }
    if (typeof cleanupTask.destroy === 'function') {
        try { cleanupTask.destroy(); } catch (_) { /* ignore */ }
    }
    cleanupTask = null;
}

module.exports = { startCleanupWorker, stopCleanupWorker, cleanupOldNotifications, cleanupOldReceipts };
