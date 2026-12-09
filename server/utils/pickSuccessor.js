// Fallback successor for an organizer who leaves without naming one. Old store builds (Android
// v10, iOS 11) never send `successorId`; rejecting them would trap the organizer in the game/group.
const { getAgeInJerusalem } = require('../shared/ageGate');

const ADULT_AGE = 18;

/**
 * Pick the earliest-joined candidate, adults before minors (an unknown age counts as adult:
 * the age gate guarantees a birth date for anyone who can act in the app).
 * @param {Array<{ userId: string, createdAt: Date|string, birthDate?: Date|string|null }>} candidates
 * @returns {string|null} the chosen userId, or null when there is nobody
 */
function pickSuccessorId(candidates) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const isMinor = (c) => {
    const age = getAgeInJerusalem(c.birthDate);
    return typeof age === 'number' && age < ADULT_AGE;
  };
  const sorted = [...candidates].sort((a, b) => {
    const am = isMinor(a) ? 1 : 0;
    const bm = isMinor(b) ? 1 : 0;
    if (am !== bm) return am - bm;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
  return sorted[0].userId;
}

module.exports = { pickSuccessorId };
