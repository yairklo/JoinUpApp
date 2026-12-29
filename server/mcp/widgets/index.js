const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { scrub } = require('../../middleware/scrubEmailNames');

const mimeType = 'text/html;profile=mcp-app';
const views = {
  games: ['find_games'],
  roster: ['get_roster', 'create_game_with_roster', 'add_players', 'remove_players'],
  teams: ['generate_teams', 'set_teams'],
};
const uri = (view) => 'ui://joinup/' + view + '-v1.html';
const viewFor = new Map(Object.entries(views).flatMap(([view, tools]) => tools.map((tool) => [tool, view])));
const file = (name) => readFileSync(join(__dirname, name), 'utf8');
const style = file('widget.css');
const script = file('widget.js');
const digest = (source) => "'sha256-" + createHash('sha256').update(source).digest('base64') + "'";
const policy =
  "default-src 'none'; base-uri 'none'; form-action 'none'; script-src " +
  digest(script) +
  '; style-src ' +
  digest(style);

function toolMeta(op) {
  const view = viewFor.get(op);
  if (!view)
    return ['share_game', 'create_claim_link'].includes(op) ? { 'openai/widgetAccessible': true } : {};
  const resourceUri = uri(view);
  return {
    ui: { resourceUri },
    'ui/resourceUri': resourceUri,
    'openai/outputTemplate': resourceUri,
    'openai/widgetAccessible': true,
  };
}

function register(server, env) {
  const web = new URL(env.MCP_WEB_ORIGIN || 'https://join-up-app.vercel.app');
  if (web.protocol !== 'https:' || web.username || web.password) throw new Error('Invalid MCP web origin');
  const meta = {
    ui: {
      permissions: { clipboardWrite: {} },
      prefersBorder: true,
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
    },
    'openai/widgetCSP': {
      connect_domains: [],
      resource_domains: [],
      frame_domains: [],
      redirect_domains: [web.origin],
    },
  };
  for (const view of Object.keys(views)) {
    const text = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>JoinUp</title>
<style>${style}</style></head><body data-view="${view}" data-origin="${web.origin}">
<main aria-live="polite">טוען…</main><aside role="status"></aside><script>${script}</script></body></html>`;
    server.registerResource('joinup-' + view, uri(view), { mimeType, _meta: meta }, async () => ({
      contents: [{ uri: uri(view), mimeType, text, _meta: meta }],
    }));
  }
}

// Only explicit domain DTO fields cross the Apps boundary. Do not forward
// request headers, raw tool arguments, nested users, image data or auth context.
function pick(row, fields) {
  const out = {};
  for (const key of fields.split(' ')) {
    const value = row[key];
    if (value instanceof Date) {
      out[key] = value.toISOString();
      continue;
    }
    if (typeof value === 'string') {
      if (/\bbearer\s+|eyJ[\w-]+\.[\w-]+\.[\w-]+|^\s*data:|data:image\/|;base64,|[?&#]token=/i.test(value)) continue;
      if (key === 'href' && !value.startsWith('https://')) continue;
      out[key] = value.slice(0, 512);
    } else if (value === null || typeof value === 'boolean' || Number.isFinite(value)) out[key] = value;
  }
  return out;
}
const gameFields =
  'id title fieldName sport start city currentPlayers maxPlayers openSpots distanceKm viewerParticipationStatus isOpenToJoin joinPolicy href';
function project(op, data, args) {
  if (data.replayed) return pick(data, 'replayed hint');
  if (op === 'find_games')
    return {
      items: data.items.map((row) => pick(row, gameFields)),
      nextOffset: data.nextOffset,
    };
  if (op === 'create_game_with_roster') return pick(data, gameFields);
  const result = pick(
    { ...data, gameId: args.gameId },
    'gameId version preview hint updated removed requireClaimApproval managerInvitation teamInvitation canEditTeams canManageRoster',
  );
  if (data.players)
    result.players = data.players.map((p) => pick(p, 'participantId name teamId isCaptain teamEditor guest'));
  if (data.teams)
    result.teams = data.teams.map((t) => ({
      ...pick(t, 'id name color'),
      ...(t.participantIds && { participantIds: t.participantIds.map((id) => pick({ id }, 'id').id) }),
    }));
  if (data.participantIds) result.participantIds = data.participantIds.map((id) => pick({ id }, 'id').id);
  return scrub(result, 0, null);
}

function result(op, data, args) {
  // A user-requested invitation is a separate capability. The iframe keeps
  // it only in a copy handler closure. Never reflect it into the model context.
  if (args.delivery === 'widget' && op === 'create_claim_link' && data.href) {
    return {
      structuredContent: { created: true },
      content: [{ type: 'text', text: 'קישור אישי נוצר' }],
      _meta: { 'joinup/claimLink': data.href },
    };
  }
  const structuredContent = viewFor.has(op) ? project(op, data, args) : data;
  return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
}
module.exports = { register, toolMeta, result };
