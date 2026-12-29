const { publicDisplayName } = require('./publicName');

const GUEST_LABEL = 'אורח';

// Prisma include for any query that feeds a roster mapper. Only the name: the seat row also
// holds the claim-token hash, which has no business in a roster payload.
const guestNameInclude = { select: { name: true } };

// Same rule as get_roster: guest names are for the game's managers and confirmed players.
// organizerId is the only authority on who organises, so a leftover ORGANIZER row does not count.
// Needs `roles` loaded to recognise a manager who is not playing; without it this fails closed.
function canSeeGuestNames(game, viewerId) {
  if (!game || !viewerId) return false;
  return game.organizerId === viewerId
    || (game.roles || []).some((r) => r.userId === viewerId && r.role !== 'ORGANIZER')
    || (game.participants || []).some((p) => p.userId === viewerId && p.status === 'CONFIRMED');
}

function participantName(p, showGuestNames, fallback) {
  if (p.userId) return publicDisplayName(p.user?.name, fallback);
  return (showGuestNames && p.guest?.name) || GUEST_LABEL;
}

// Legacy clients key players by account id. Guest aliases are game-local
// display identifiers only and never authenticate a principal.
function playerKey(p) {
  return p.userId || 'guest:' + p.id;
}

function playerFilter(keys) {
  const ids = keys.map(String);
  return { OR: [
    { userId: { in: ids.filter(id => !id.startsWith('guest:')) } },
    { userId: null, id: { in: ids.filter(id => id.startsWith('guest:')).map(id => id.slice(6)) } },
  ] };
}
module.exports = {
  GUEST_LABEL,
  guestNameInclude,
  canSeeGuestNames,
  participantName,
  playerKey,
  playerFilter,
};
