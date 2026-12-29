// Server-side switch + exemptions for the age gate (statuses live in shared/ageGate.js).
// Kept out of utils/auth.js so callers still work when tests mock the auth module.
const {
  AGE_GATE_STATUS,
  ADULT_AGE,
  MIN_AGE,
  getAgeGateStatus,
  getAgeInJerusalem,
} = require('../shared/ageGate');

// Off until AGE_GATE_ENFORCED=true, so it can be switched on once app builds that show the
// age-gate screen are out (older builds would otherwise just see 403s everywhere).
function isAgeGateEnforced() {
  return process.env.AGE_GATE_ENFORCED === 'true';
}

// Routes a user must reach to clear the gate (or leave): read own status, submit it, delete account.
function isAgeGateExempt(req) {
  const url = (req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
  if (url === '/api/users/me') return req.method === 'GET' || req.method === 'DELETE';
  return req.method === 'POST' && url === '/api/users/me/age-gate';
}

/**
 * Aligns roster/MCP age-gate enforcement with isAgeGateEnforced(): when globally enforced,
 * requires full AGE_GATE_STATUS.OK; when off, still rejects known UNDER_MIN_AGE or
 * unconsented minors whenever birthDate is already recorded.
 */
function isAgeGateAllowed(row) {
  const status = getAgeGateStatus(row);
  if (status === AGE_GATE_STATUS.OK) return true;
  if (isAgeGateEnforced()) return false;
  const age = getAgeInJerusalem(row && row.birthDate);
  if (age !== null && age < MIN_AGE) return false;
  if (age !== null && age < ADULT_AGE && !(row && row.guardianConsentAt)) return false;
  return true;
}

module.exports = { isAgeGateEnforced, isAgeGateExempt, isAgeGateAllowed };
