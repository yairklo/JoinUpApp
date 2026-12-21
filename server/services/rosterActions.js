const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const roster = require('./roster');
const games = require('./gameActions');
const schemas = { ...roster.schemas, ...games.schemas };
const { scrub } = require('../middleware/scrubEmailNames');
const { getAgeGateStatus, AGE_GATE_STATUS } = require('../shared/ageGate');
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
  return z.object({ ...fields, ...(reads.has(op) ? {} : { idempotencyKey: z.string().uuid() }) }).strict();
}
async function active(id) {
  const row = await prisma.user.findUnique({ where: { id } });
  roster.check(row && !row.deletedAt, 'ACCOUNT_DELETED');
  roster.check(getAgeGateStatus(row) === AGE_GATE_STATUS.OK, 'AGE_GATE_REQUIRED');
}
async function invoke(op, args, user, io) {
  const { idempotencyKey, ...input } = schema(op).parse(args);
  if (!guest.has(op)) roster.check(user);
  if (user) await active(user.id);
  if (idempotencyKey) {
    const key = roster.hash([user.id, idempotencyKey]);
    const digest = roster.hash([op, input]);
    try {
      await prisma.rosterReceipt.create({ data: { key, digest } });
    } catch (e) {
      if (e.code !== 'P2002') throw e;
      const old = await prisma.rosterReceipt.findUnique({ where: { key } });
      roster.check(false, old?.digest === digest ? 'ALREADY_SUBMITTED' : 'KEY_CONFLICT');
    }
  }
  const service = Object.hasOwn(games.schemas, op) ? games : roster;
  return scrub(await service.run(op, input, user, io), 0, null);
}
function error(e) {
  return {
    code:
      e.reason ||
      (e instanceof z.ZodError ? 'INVALID_INPUT' : e.code === 'P2002' ? 'CONFLICT' : 'OPERATION_FAILED'),
  };
}
module.exports = { reads, guest, schema, invoke, error, operations: () => Object.keys(schemas) };
