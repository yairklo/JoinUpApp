// Wakes the reminder planner after a roster change has COMMITTED.
//
// A new/confirmed Participation is a new reminder moment, and the reminder driver sleeps until the
// next one it knows about. Call this from the service/handler code once the roster transaction has
// finished (never inside it: the planner would read the old state). It replaces a regex on request
// paths, which silently stopped covering any route that was added or renamed.
//
// Debounced by the driver and forwarded to the job leader when this process is not the runner;
// an early wake from a leave/remove is harmless. Never throws: a failed wake must not fail a
// request whose write already succeeded (the planner re-plans on its own within MAX_SLEEP_MS).
const gameScheduler = require('./gameScheduler');

function nudgeAfterRosterCommit() {
  try {
    gameScheduler.nudgeReminders();
  } catch (err) {
    console.error('[REMINDERS] roster wake failed:', err);
  }
}

module.exports = { nudgeAfterRosterCommit };
