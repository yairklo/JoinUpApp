(() => {
  'use strict';
  const root = document.querySelector('main'),
    status = document.querySelector('aside');
  const web = document.body.dataset.origin;
  const pending = new Map();
  let host,
    sequence = 0;
  function send(message) {
    window.parent.postMessage({ jsonrpc: '2.0', ...message }, host && host !== 'null' ? host : '*');
  }
  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('timeout'));
      }, 60000);
      pending.set(id, (response) => {
        clearTimeout(timer);
        if (response.error || response.result?.isError) reject(new Error('request failed'));
        else resolve(response.result);
      });
      send({ method, params, id });
    });
  }
  const call = (name, args) => request('tools/call', { name, arguments: args });
  async function tool(name, args) {
    const { structuredContent: data } = await call(name, args);
    if (!data || data.replayed) throw new Error('Check current state');
    return data;
  }
  function element(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function box(...nodes) {
    const row = element('div', null, 'row');
    row.append(...nodes);
    return row;
  }
  function fail() {
    status.textContent = 'לא ניתן להשלים את הפעולה. בדקו הרשאות ורעננו את הסגל.';
  }
  function button(label, action, primary = false) {
    const b = element('button', label, primary ? 'primary' : '');
    b.addEventListener('click', async () => {
      b.disabled = true;
      status.textContent = '';
      try {
        await action(b);
      } catch {
        fail();
      } finally {
        b.disabled = false;
      }
    });
    return b;
  }
  function start(title, back) {
    status.textContent = '';
    const header = box(element('h2', title), element('b', 'JoinUp', 'brand'));
    if (back) header.prepend(button('חזרה', back));
    root.replaceChildren(header);
  }
  const gameUrl = (id) => web + '/games/' + encodeURIComponent(id);
  const date = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  function games(data) {
    start('משחקים זמינים');
    if (!data.items.length) root.append(element('p', 'לא נמצאו משחקים בחיפוש הזה'));
    for (const g of data.items) {
      const card = element('article');
      const when = new Date(g.start);
      card.append(
        box(
          element(
            'span',
            { SOCCER: 'כדורגל', BASKETBALL: 'כדורסל', TENNIS: 'טניס' }[g.sport] || g.sport,
            'badge',
          ),
          element('time', Number.isFinite(+when) ? date.format(when) : ''),
        ),
        element('h3', g.title || g.sport),
        element(
          'p',
          [g.fieldName, g.city, g.distanceKm != null ? g.distanceKm + ' ק״מ' : null]
            .filter(Boolean)
            .join(' · '),
        ),
        box(
          element(
            'strong',
            g.openSpots
              ? g.openSpots + ' מקומות פנויים'
              : g.currentPlayers >= g.maxPlayers
                ? 'מלא'
                : 'ההרשמה סגורה',
          ),
          element('bdi', g.currentPlayers + ' / ' + g.maxPlayers),
        ),
        box(
          button(
            'לסגל',
            async () => roster(await tool('get_roster', { gameId: g.id }), () => games(data)),
            true,
          ),
          button('פתיחה ב־JoinUp', () => request('ui/open-link', { url: gameUrl(g.id) })),
        ),
      );
      if (g.viewerParticipationStatus !== 'CONFIRMED')
        card.append(element('small', 'הסגל זמין למנהלים ולמשתתפים מאושרים בלבד'));
      root.append(card);
    }
  }
  async function copy(url) {
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = 'הקישור הועתק';
    } catch {
      if (url.includes('/claim#')) {
        status.textContent = 'כדי להעתיק את הקישור האישי יש לאפשר גישה ללוח ולנסות שוב.';
        return;
      }
      const field = element('input');
      field.readOnly = true;
      field.value = url;
      field.dir = 'ltr';
      status.replaceChildren(element('label', 'העתיקו את הקישור המסומן'), field);
      field.focus();
      field.select();
      field.addEventListener('blur', () => field.remove(), { once: true });
    }
  }
  function invitation(gameId, participantId) {
    let link;
    const idempotencyKey = crypto.randomUUID();
    return button('יצירת קישור אישי (מחליף קיים)', async (b) => {
      if (link) return copy(link);
      const result = await call('create_claim_link', {
        gameId,
        participantId,
        idempotencyKey,
        delivery: 'widget',
      });
      const url = new URL(result._meta?.['joinup/claimLink']);
      const params = new URLSearchParams(url.hash.slice(1));
      if (
        url.origin !== web ||
        url.pathname !== '/claim' ||
        params.get('gameId') !== gameId ||
        params.get('participantId') !== participantId ||
        !/^[-_\w]{43}$/.test(params.get('token'))
      )
        throw new Error();
      link = url.href;
      b.textContent = 'העתקת קישור אישי';
    });
  }
  function roster(data, back) {
    const { gameId, players, teams } = data;
    start('סגל המשחק · ' + players.length, back);
    const actions = box();
    if (data.canEditTeams)
      actions.append(
        button(
          'תצוגה מקדימה של הקבוצות',
          async () => {
            const count = teams?.length >= 2 ? teams.length : 2;
            const split = await tool('generate_teams', { gameId, count });
            showTeams(split, data, () => roster(data, back));
          },
          true,
        ),
      );
    actions.append(
      button('שיתוף המשחק', async (share) => {
        const { href } = await tool('share_game', { gameId });
        if (href !== gameUrl(gameId)) throw new Error();
        share.replaceWith(
          button('העתקת קישור למשחק', () => copy(href)),
          button('פתיחת המשחק', () => request('ui/open-link', { url: href })),
        );
      }),
    );
    root.append(actions);
    for (const guest of [false, true]) {
      const list = players.filter((p) => !!p.guest === guest);
      if (!list.length) continue;
      const section = element('article');
      section.append(element('h3', (guest ? 'אורחים' : 'שחקנים רשומים') + ' · ' + list.length));
      for (const p of list) {
        const row = box(element('bdi', p.name || 'שחקן'));
        const team = teams.find((t) => t.id === p.teamId);
        if (team) row.append(element('span', team.name, 'badge'));
        if (guest && data.canManageRoster) row.append(invitation(gameId, p.participantId));
        section.append(row);
      }
      root.append(section);
    }
  }
  function showTeams(data, current, back) {
    const { gameId, teams, preview, version } = data;
    start('חלוקה לקבוצות', back);
    if (preview) root.append(element('p', 'תצוגה מקדימה · החלוקה טרם נשמרה', 'notice'));
    const grid = element('div', null, 'grid');
    for (const t of teams || current.teams) {
      const members = current.players.filter((p) =>
        t.participantIds ? t.participantIds.includes(p.participantId) : p.teamId === t.id,
      );
      const col = element('article');
      col.append(element('h3', t.name + ' · ' + members.length));
      for (const p of members) col.append(element('p', (p.name || 'שחקן') + (p.guest ? ' · אורח' : '')));
      grid.append(col);
    }
    root.append(grid);
    if (!preview) {
      if (!grid.children.length) root.append(element('p', 'אין כרגע חלוקה לקבוצות'));
      return;
    }
    if (version !== current.version) {
      fail();
      return;
    }
    const idempotencyKey = crypto.randomUUID();
    root.append(
      button(
        'שמירת הקבוצות',
        async () => {
          const saved = await tool('set_teams', { gameId, teams, version, idempotencyKey });
          if (!saved.updated) throw new Error();
          showTeams({ gameId, teams }, current);
          status.textContent = 'הקבוצות נשמרו';
        },
        true,
      ),
    );
  }
  async function render(data) {
    if (!data || data.replayed) {
      start('בדקו את מצב המשחק');
      return;
    }
    if (data.items) return games(data);
    const gameId = data.gameId || data.id;
    if (!gameId) throw new Error('missing game');
    const current = data.players ? data : await tool('get_roster', { gameId });
    if (data.preview || data.updated) return showTeams(data, current);
    roster(current);
  }
  function theme(context) {
    if (['light', 'dark'].includes(context?.theme)) document.documentElement.dataset.theme = context.theme;
  }
  window.addEventListener('message', (event) => {
    const m = event.data;
    if (
      event.source !== window.parent ||
      m?.jsonrpc !== '2.0' ||
      (host !== undefined && event.origin !== host)
    )
      return;
    if (!m.method && pending.has(m.id)) {
      host = event.origin;
      pending.get(m.id)(m);
      pending.delete(m.id);
      return;
    }
    if (host === undefined) return;
    if (m.method === 'ui/notifications/tool-result') {
      // Hosts may echo action receipts while the roster still owns the copy buttons.
      const data = m.params?.structuredContent;
      if (!Array.isArray(data?.items) && !data?.gameId && !data?.id) return;
      render(data).catch(fail);
    }
    if (m.method === 'ui/notifications/host-context-changed') theme(m.params);
    if (m.method === 'ui/resource-teardown') {
      root.replaceChildren();
      send({ id: m.id, result: {} });
    }
  });
  request('ui/initialize', {
    appInfo: { name: 'JoinUp', version: '1.0.0' },
    appCapabilities: {},
    protocolVersion: '2026-01-26',
  })
    .then((result) => {
      theme(result.hostContext);
      send({ method: 'ui/notifications/initialized', params: {} });
      new ResizeObserver(() =>
        send({ method: 'ui/notifications/size-changed', params: { height: document.body.offsetHeight } }),
      ).observe(document.body);
    })
    .catch(fail);
})();
