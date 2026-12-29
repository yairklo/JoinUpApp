const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const roster = require('./roster');
const games = require('./gameActions');
const schemas = { ...roster.schemas, ...games.schemas };
const { scrub } = require('../middleware/scrubEmailNames');
const { isAgeGateAllowed } = require('../utils/ageGatePolicy');
const { safeUpsertUserFromAuth } = require('../utils/userSync');
const reads = new Set([
  'share_game',
  'claim_options',
  'generate_teams',
  'get_roster',
  'list_claims',
  'list_groups',
  'find_games',
  'get_game',
  'find_friends',
  'get_field_activity',
  'find_fields',
]);
const guest = new Set(['find_games', 'get_game', 'find_fields']);
function schema(op) {
  const fields = schemas[op];
  roster.check(Object.hasOwn(schemas, op), 'UNKNOWN_TOOL');
  // guid(), not uuid(): zod 4's uuid() also checks the version bits, and clients make up keys.
  return z.object({ ...fields, ...(reads.has(op) ? {} : { idempotencyKey: z.guid() }) }).strict();
}
async function active(user) {
  let row = await prisma.user.findUnique({ where: { id: user.id } });
  if (!row) row = await safeUpsertUserFromAuth(prisma, user);
  roster.check(row && !row.deletedAt, 'ACCOUNT_DELETED');
  roster.check(isAgeGateAllowed(row), 'AGE_GATE_REQUIRED');
}
async function invoke(op, args, user, io) {
  const { idempotencyKey, ...input } = schema(op).parse(args);
  if (!guest.has(op)) roster.check(user);
  if (user) await active(user);
  if (idempotencyKey) {
    const key = roster.hash([user.id, idempotencyKey]);
    const digest = roster.hash([op, input]);
    try {
      await prisma.rosterReceipt.create({ data: { key, digest } });
    } catch (e) {
      if (e.code !== 'P2002') throw e;
      const old = await prisma.rosterReceipt.findUnique({ where: { key } });
      roster.check(old?.digest === digest, 'KEY_CONFLICT');
      // Reservations precede execution. Do not imply success or replay private results.
      return { replayed: true, hint: 'Already submitted. Check current state before retrying.' };
    }
  }
  const service = Object.hasOwn(games.schemas, op) ? games : roster;
  return scrub(await service.run(op, input, user, io), 0, null);
}
const STATUS_TO_CODE = {
  400: 'INVALID_INPUT',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};
function error(e) {
  return {
    code:
      e.reason ||
      (e instanceof z.ZodError
        ? 'INVALID_INPUT'
        : e.code === 'P2002'
          ? 'CONFLICT'
          : e.code === 'P2025'
            ? 'NOT_FOUND'
            : STATUS_TO_CODE[e.status] || 'OPERATION_FAILED'),
  };
}
module.exports = { reads, guest, schema, invoke, error, operations: () => Object.keys(schemas) };
