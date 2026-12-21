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
module.exports = { playerKey, playerFilter };
