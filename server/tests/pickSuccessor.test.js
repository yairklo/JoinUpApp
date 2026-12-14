const { pickSuccessorId } = require('../utils/pickSuccessor');

describe('pickSuccessorId', () => {
  const adult = new Date('1990-01-01');
  const minor = new Date(Date.now() - 15 * 365 * 24 * 3600 * 1000);
  test('empty -> null', () => expect(pickSuccessorId([])).toBeNull());
  test('earliest joined wins', () => {
    expect(pickSuccessorId([
      { userId: 'b', createdAt: new Date('2026-02-01'), birthDate: adult },
      { userId: 'a', createdAt: new Date('2026-01-01'), birthDate: adult },
    ])).toBe('a');
  });
  test('adults before earlier-joined minors', () => {
    expect(pickSuccessorId([
      { userId: 'kid', createdAt: new Date('2026-01-01'), birthDate: minor },
      { userId: 'grown', createdAt: new Date('2026-03-01'), birthDate: adult },
    ])).toBe('grown');
  });
  test('only minors still yields the earliest minor', () => {
    expect(pickSuccessorId([{ userId: 'kid', createdAt: new Date(), birthDate: minor }])).toBe('kid');
  });
});
