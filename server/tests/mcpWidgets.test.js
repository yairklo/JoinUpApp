const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const widgets = require('../mcp/widgets');

// Run the exact embedded script against a small host and DOM. Fail on HTML sinks.
async function host() {
  class Node {
    children = [];
    dataset = {};
    textContent = '';
    set innerHTML(_) {
      throw new Error('unsafe HTML');
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    prepend(...nodes) {
      this.children.unshift(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = nodes;
    }
    addEventListener(name, fn) {
      this[name] = fn;
    }
    all() {
      return [this, ...this.children.flatMap((n) => n.all())];
    }
  }
  const main = new Node(),
    status = new Node(),
    messages = [];
  const parent = { postMessage: (m) => messages.push(m) };
  let receive, read;
  widgets.register(
    {
      registerResource(name, uri, meta, fn) {
        if (name === 'joinup-games') read = fn;
      },
    },
    {},
  );
  const html = (await read()).contents[0].text;
  const web = 'https://join-up-app.vercel.app';
  const clipboard = { writeText: jest.fn() };
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    crypto: { randomUUID },
    URL,
    URLSearchParams,
    navigator: { clipboard },
    setTimeout,
    clearTimeout,
    window: {
      parent,
      addEventListener: (_, fn) => {
        receive = fn;
      },
    },
    document: {
      querySelector: (s) => (s === 'main' ? main : status),
      createElement: () => new Node(),
      body: { dataset: { origin: web } },
    },
    ResizeObserver: class {
      observe() {}
    },
  });
  async function send(data, origin = 'https://host.example') {
    receive({ source: parent, origin, data: { jsonrpc: '2.0', ...data } });
    await new Promise((resolve) => setImmediate(resolve));
  }
  const latest = () => messages.at(-1);
  const reply = (structuredContent, _meta) => send({ id: latest().id, result: { structuredContent, _meta } });
  const show = (structuredContent, origin) =>
    send({ method: 'ui/notifications/tool-result', params: { structuredContent } }, origin);
  const texts = () => main.all().map((n) => n.textContent);
  const click = (label) =>
    main
      .all()
      .find((n) => n.textContent === label)
      .click();
  expect(latest().method).toBe('ui/initialize');
  await send({ id: latest().id, result: {} });
  expect(latest().method).toBe('ui/notifications/initialized');
  return { latest, reply, show, click, texts, clipboard, web };
}
test('cards and guests use literal text, host navigation, isolated invitation copy and versioned team save', async () => {
  const { latest, reply, show, click, texts, clipboard, web } = await host();
  const attack = '</script><img src=x onerror=alert(1)>';
  const gameId = 'g',
    version = 'v';
  const data = {
    items: [{ title: attack, id: gameId, start: '2026-06-15T14:00:00Z', sport: 'SOCCER', distanceKm: 0.5 }],
  };
  await show(data, 'https://other.example');
  expect(texts()).not.toContain(attack);
  await show(data);
  expect(texts()).toContain(attack);
  expect(texts().join(' ')).toContain('17:00');
  const open = click('פתיחה ב־JoinUp');
  expect(latest()).toMatchObject({ method: 'ui/open-link', params: { url: web + '/games/g' } });
  await reply({});
  await open;
  const view = click('לסגל');
  expect(latest()).toMatchObject({
    method: 'tools/call',
    params: { name: 'get_roster', arguments: { gameId } },
  });
  await reply({
    gameId,
    version,
    players: [
      { name: attack, guest: true, participantId: 'p' },
      { name: 'Dan', participantId: 'd' },
    ],
    teams: [],
    canManageRoster: true,
    canEditTeams: true,
  });
  await view;
  expect(texts()).toContain(attack);
  const invite = click('יצירת קישור אישי (מחליף קיים)');
  expect(latest().params.arguments.delivery).toBe('widget');
  const link = web + '/claim#gameId=g&participantId=p&token=' + 'x'.repeat(43);
  await reply({ created: true }, { 'joinup/claimLink': link });
  await invite;
  const roster = texts();
  await show({ created: true });
  await show({ href: web + '/games/g' });
  expect(texts()).toEqual(roster);
  await click('העתקת קישור אישי');
  expect(clipboard.writeText).toHaveBeenCalledWith(link);
  expect(texts().join('')).not.toContain(link);
  const generate = click('תצוגה מקדימה של הקבוצות');
  expect(latest().params.name).toBe('generate_teams');
  expect(latest().params.arguments.count).toBe(2);
  const teams = ['p', 'd'].map((id) => ({ name: id, color: '#112233', participantIds: [id] }));
  await reply({ gameId, version, teams, preview: true });
  await generate;
  expect(texts().join('')).toContain('טרם נשמרה');
  const save = click('שמירת הקבוצות');
  expect(latest().params).toEqual({
    name: 'set_teams',
    arguments: { gameId, version, teams, idempotencyKey: expect.any(String) },
  });
  await reply({ gameId, updated: true });
  await save;
  expect(texts()).not.toContain('שמירת הקבוצות');
  expect(texts()).toContain('Dan');
});

test('standalone results load authorized roster state and never offer stale or duplicate saves', async () => {
  const { latest, reply, show, texts } = await host();
  const gameId = 'g';
  const current = {
    gameId,
    version: 'current',
    players: [{ participantId: 'p', teamId: 'one', name: 'דנה', guest: false }],
    teams: [{ id: 'one', name: 'ירוק' }],
  };
  for (const data of [{ id: gameId }, { gameId, participantIds: ['p'] }, { gameId, removed: 1 }]) {
    await show(data);
    expect(latest().params).toEqual({ name: 'get_roster', arguments: { gameId } });
    await reply(current);
    expect(texts()).toEqual(expect.arrayContaining(['דנה', 'ירוק']));
  }
  await show({ gameId, updated: true });
  await reply(current);
  expect(texts()).toEqual(expect.arrayContaining(['ירוק · 1', 'דנה']));
  expect(texts()).not.toContain('שמירת הקבוצות');
  await show({ gameId, preview: true, version: 'old', teams: [{ name: 'א', participantIds: ['p'] }] });
  await reply(current);
  expect(texts()).not.toContain('שמירת הקבוצות');
});

test('preview preserves the existing number of teams', async () => {
  const { show, latest, click, reply } = await host();
  const teams = ['a', 'b', 'c'].map((id) => ({ id, name: id }));
  await show({ gameId: 'g', version: 'v', teams, players: [], canEditTeams: true });
  const preview = click('תצוגה מקדימה של הקבוצות');
  expect(latest().params.arguments).toEqual({ gameId: 'g', count: 3 });
  await reply({ gameId: 'g', version: 'v', preview: true, teams });
  await preview;
});

test('search keeps ordinary data: text and rejects inline media', () => {
  const title = 'Match data: Friday';
  const items = [title, '  DaTa:text/plain,abc', 'photo DATA:image/png,abc', 'foo;BASE64,abc']
    .map((title) => ({ title }));
  const result = widgets.result('find_games', { items, nextOffset: null }, {});
  expect(result.structuredContent.items).toEqual([{ title }, {}, {}, {}]);
});
