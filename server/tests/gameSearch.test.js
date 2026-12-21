const { rankGames, searchWindow, distanceKm } = require('../services/gameSearch');
const { schema } = require('../services/rosterActions');
const now = new Date('2027-01-01T10:00:00Z');
const origin = { lat: 0, lng: 0 };
function game(id, lng, hour, maxPlayers = 2) {
  return {
    id,
    start: new Date(Date.UTC(2027, 0, 2, hour)),
    maxPlayers,
    participants: [{ status: 'CONFIRMED' }],
    isOpenToJoin: true,
    field: { lat: 0, lng },
  };
}
test('availability, proximity, time and ID form a deterministic ordering', () => {
  const games = [
    game('full', 0, 10, 1),
    game('far', 1, 8),
    game('late', 0.1, 18),
    game('b', 0.1, 15),
    game('a', 0.1, 15),
    game('unknown', null, 7),
  ];
  const ids = (filters) => rankGames(games, filters, now).map((r) => r.game.id);
  expect(ids(origin)).toEqual(['a', 'b', 'late', 'far', 'unknown', 'full']);
  expect(ids({ openSpotsOnly: true })).toEqual(['unknown', 'far', 'a', 'b', 'late']);
  expect(ids({ ...origin, radiusKm: 12, openSpotsOnly: true })).toEqual(['a', 'b', 'late']);
  expect(ids({ startAfter: '17:00' })).toEqual(['a', 'b', 'late']);
});
test('custom coordinates override venue and missing location never qualifies for radius', () => {
  const g = { ...game('a', 0, 8), customLat: 0, customLng: 1 };
  expect(distanceKm(origin, g)).toBeCloseTo(111.195, 2);
  expect(rankGames([g, game('b', null, 9)], { ...origin, radiusKm: 110 }, now)).toEqual([]);
});
test('guest seats and pending offers reserve space, ordinary requests do not', () => {
  const g = game('a', 0, 9, 4);
  g.participants.push(
    { status: 'CONFIRMED', userId: null },
    { status: 'PENDING', isWaitlistOffer: true },
    { status: 'PENDING' },
  );
  expect(rankGames([g], { minOpenSpots: 2 }, now)).toEqual([]);
  expect(rankGames([g], {}, now)[0].openSpots).toBe(1);
  expect(
    rankGames(
      [
        { ...g, isOpenToJoin: false },
        { ...g, registrationOpensAt: g.start },
      ],
      { openSpotsOnly: true },
      now,
    ),
  ).toEqual([]);
});
test('Jerusalem date bounds use exclusive next midnight', () => {
  expect(searchWindow({ dateFrom: '2027-06-03', dateTo: '2027-06-04' }, now)).toEqual({
    gte: new Date('2027-06-02T21:00Z'),
    lt: new Date('2027-06-04T21:00Z'),
  });
  expect(searchWindow({ date: '2027-01-01' }, now).gte).toEqual(now);
});
test.each([
  { lat: 0 },
  { lng: 3 },
  { radiusKm: 5 },
  { date: '2027-02-01', dateTo: '2027-02-02' },
  { dateFrom: '2027-01-03', dateTo: '2027-01-02' },
])('rejects inconsistent filters %j', (filters) => {
  expect(() => searchWindow(filters, now)).toThrow();
});
test.each([
  { startAfter: '25:00' },
  { minOpenSpots: -1 },
  { lat: 95 },
  { radiusKm: 0 },
  { date: '2027-02-30' },
])('rejects malformed filters %j', (filters) => {
  expect(schema('find_games').safeParse(filters).success).toBe(false);
});
test.each([
  ['2027-03-26', 23],
  ['2027-10-31', 25],
])('local date %s respects daylight saving transitions', (date, hours) => {
  const { gte, lt } = searchWindow({ date }, now);
  expect((lt - gte) / 3600000).toBe(hours);
});
