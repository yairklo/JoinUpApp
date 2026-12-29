const { parseJerusalemTimeToUTC, formatJerusalemTime, formatJerusalemDate } = require('../utils/timezone');

function invalid() {
  throw Object.assign(new Error('Invalid game search filters'), { status: 400 });
}

// The offset at 00:00 UTC may have changed since local midnight.
// Correct the initial estimate against its actual Jerusalem wall clock.
function localMidnight(day) {
  const estimate = parseJerusalemTimeToUTC(day, '00:00');
  const wall = formatJerusalemDate(estimate) + 'T' + formatJerusalemTime(estimate) + ':00Z';
  return new Date(estimate.getTime() + Date.parse(day) - Date.parse(wall));
}

// Local days can be 23 or 25 hours. Convert each midnight independently.
function searchWindow(filters, now = new Date()) {
  const { date, dateFrom, dateTo, lat, lng, radiusKm } = filters;
  if (date && (dateFrom || dateTo)) invalid();
  if (dateFrom && dateTo && dateFrom > dateTo) invalid();
  if ((lat == null) !== (lng == null) || (radiusKm != null && lat == null)) invalid();
  const from = date || dateFrom;
  const to = date || dateTo;
  const start = { gte: now };
  if (from) {
    const midnight = localMidnight(from);
    if (midnight > now) start.gte = midnight;
  }
  if (to) {
    const next = new Date(to);
    next.setUTCDate(next.getUTCDate() + 1);
    start.lt = localMidnight(next.toISOString().slice(0, 10));
  }
  return start;
}

function distanceKm(origin, game) {
  const custom = game.customLat != null && game.customLng != null;
  const lat = custom ? game.customLat : game.field?.lat;
  const lng = custom ? game.customLng : game.field?.lng;
  if (![origin.lat, origin.lng, lat, lng].every(Number.isFinite)) return null;
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat - origin.lat) * rad) / 2) ** 2 +
    Math.cos(origin.lat * rad) * Math.cos(lat * rad) * Math.sin(((lng - origin.lng) * rad) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, a)));
}

function openSpots(game, now) {
  if (game.registrationRestricted || (game.lotteryEnabled && !game.lotteryExecutedAt)) return 0;
  if (!game.isOpenToJoin || game.registrationOpensAt > now) return 0;
  const allocated = game.participants.filter(
    (p) => p.status === 'CONFIRMED' || (p.status === 'PENDING' && p.isWaitlistOffer),
  ).length;
  return Math.max(0, game.maxPlayers - allocated);
}

// Keep physical radius filtering separate from the optional travel cost.
function rankGames(games, filters, now, travelCost = (_, km) => km) {
  const minimum = Math.max(filters.openSpotsOnly ? 1 : 0, filters.minOpenSpots ?? 0);
  const ranked = [];
  for (const game of games) {
    if (filters.startAfter && formatJerusalemTime(game.start) < filters.startAfter) continue;
    const spots = openSpots(game, now);
    if (spots < minimum) continue;
    const km = distanceKm(filters, game);
    if (filters.radiusKm != null && (km == null || km > filters.radiusKm)) continue;
    ranked.push({
      game,
      openSpots: spots,
      distanceKm: km,
      cost: km == null ? Infinity : travelCost(game, km),
    });
  }
  return ranked.sort(
    (a, b) =>
      Number(b.openSpots > 0) - Number(a.openSpots > 0) ||
      a.cost - b.cost ||
      a.game.start - b.game.start ||
      a.game.id.localeCompare(b.game.id),
  );
}

module.exports = { searchWindow, distanceKm, rankGames };
