const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const { clerkClient, getClerkUserCached, mapAuthenticatedUser } = require('../utils/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const widgets = require('./widgets');
const actions = require('../services/rosterActions');
const ALLOWED_ACCESS_TOKEN_TYPES = new Set(['at+jwt', 'application/at+jwt']);
const AUTH_SERVER_METADATA_TTL_MS = 5 * 60 * 1000;
const leaveReasons = {
  NOT_ON_ROSTER: 'You are not participating in this game.',
  SUCCESSOR_REQUIRED: 'Choose a confirmed successor account or use cancel_game to cancel the game.',
  NO_CONFIRMED_SUCCESSOR: 'No confirmed account can take over. Add a registered player or use cancel_game.',
  INVALID_SUCCESSOR: 'Choose another confirmed participant by account ID.',
  LEAVE_CONFLICT: 'The roster changed. Refresh it before leaving.',
  GAME_NOT_OPEN: 'A cancelled or completed game cannot be left.',
};
const descriptions = {
  find_games: 'Upcoming games. Use date or inclusive dateFrom/dateTo (YYYY-MM-DD), startAfter (HH:mm inclusive, Jerusalem), minOpenSpots, and lat/lng with optional radiusKm. Available games first, then nearest and soonest. Continue with nextOffset.',
  create_game_with_roster:
    'Create one game. Include the organizer automatically. Use friendId for verified friends or name for an unlinked seat. Duration in hours.',
  get_roster: 'Get participant IDs, invitation flags, teams and the current roster version.',
  add_players: 'Reserve places in one transaction. Never infer a friendId from a name.',
  create_claim_link: 'Issue a 24-hour private link to a single named seat. Replaces the prior link. Omit delivery unless invoked by the roster widget.',
  create_roster_link:
    'Issue a 24-hour shared link exposing unclaimed names. Anyone with the link may select a seat.',
  set_claim_policy: 'Require or disable manager review. By default valid links claim immediately.',
  request_claim:
    'Link the signed-in account to the selected guest seat. Pass the invitation token from the link.',
  cancel_game: 'Organizer only. Cancel this game after explicit confirmation. Requires confirm: true.',
  leave_game: 'Leave a game. Organizers must provide a confirmed successor account ID or use cancel_game.',
  generate_teams: 'Preview only. No teams are saved until you call set_teams with the proposed teams and version.',
  set_teams: 'Replace all team assignments using get_roster version. Omitted participants become unassigned.',
  report_field_activity:
    'Report observed crowding from 1 (quiet) to 5 (busy). One report per hour per field.',
  invite_team_editor: 'Invite a registered participant to edit teams only. Requires their acceptance.',
  invite_manager: 'Invite a registered participant to manage the game. Requires their acceptance.',
  send_game_message: 'Send a confirmed message to the group chat for this game.',
};
function parseScopeValue(raw) {
  if (Array.isArray(raw)) {
    return raw
      .filter((s) => typeof s === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(/\s+/).filter(Boolean);
  }
  return [];
}
function extractScopes(payload) {
  const fromScp = parseScopeValue(payload?.scp);
  const fromScope = parseScopeValue(payload?.scope);
  return [...new Set([...fromScp, ...fromScope])];
}
function normalizeHost(host) {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/:443$/, '');
}
function validateGrant(payload, clients = []) {
  const scopes = extractScopes(payload);
  const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : '';
  const clientId = typeof payload?.client_id === 'string' ? payload.client_id.trim() : '';
  if (
    !sub ||
    !clientId ||
    (clients.length > 0 && !clients.includes(clientId)) ||
    !scopes.includes('joinup:read')
  )
    throw new Error('Invalid grant');
  return { id: sub, write: scopes.includes('joinup:write') };
}
function mount(app, getIo, env = process.env) {
  const resource = new URL(env.MCP_PUBLIC_URL);
  const issuer = new URL(env.MCP_ISSUER);
  const issuerUrl = issuer.href.replace(/\/+$/, '');
  const jwks = new URL(env.MCP_JWKS_URL || issuer.origin + '/.well-known/jwks.json');
  const clients = (env.MCP_CLIENT_IDS || '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && x !== '*');
  const allowedOrigins = (env.MCP_ALLOWED_ORIGINS || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const requireAuth = env.MCP_REQUIRE_AUTH === 'true';
  if (
    resource.pathname !== '/mcp' ||
    [resource, issuer, jwks].some((u) => u.protocol !== 'https:')
  )
    throw new Error('Invalid MCP configuration');
  const keys = createRemoteJWKSet(jwks);
  const metadata = '/.well-known/oauth-protected-resource';
  const challenge = 'Bearer resource_metadata="' + resource.origin + metadata + '/mcp"';
  const authChallenge = (scopes) => (scopes ? `${challenge}, scope="${scopes}"` : challenge);
  const setDiscoveryCors = (res) =>
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Accept, Content-Type, MCP-Protocol-Version',
    });
  app.options([metadata, metadata + '/mcp', '/.well-known/oauth-authorization-server'], (req, res) =>
    setDiscoveryCors(res).sendStatus(204),
  );
  app.get([metadata, metadata + '/mcp'], (req, res) =>
    setDiscoveryCors(res).json({
      resource: resource.href,
      authorization_servers: [issuerUrl],
      bearer_methods_supported: ['header'],
      scopes_supported: ['joinup:read', 'joinup:write'],
    }),
  );
  // RFC 8414 fallback for MCP clients (e.g. 2025-03-26) that probe the resource origin directly.
  let cachedAuthServerMetadata = null;
  let cachedAuthServerMetadataAt = 0;
  app.get('/.well-known/oauth-authorization-server', async (req, res) => {
    setDiscoveryCors(res);
    const now = Date.now();
    if (cachedAuthServerMetadata && now - cachedAuthServerMetadataAt < AUTH_SERVER_METADATA_TTL_MS) {
      return res.set('Cache-Control', 'public, max-age=300').json(cachedAuthServerMetadata);
    }
    try {
      const upstream = await fetch(`${issuerUrl}/.well-known/oauth-authorization-server`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!upstream.ok) return res.sendStatus(502);
      const body = await upstream.json();
      cachedAuthServerMetadata = body;
      cachedAuthServerMetadataAt = now;
      return res.set('Cache-Control', 'public, max-age=300').json(body);
    } catch {
      return res.sendStatus(502);
    }
  });
  const limit = (prefix, max) => createRateLimiter({ prefix, windowMs: 60000, max });
  const write = limit('mcp-write', 15);
  app.all(
    '/mcp',
    (req, res, next) => {
      if (normalizeHost(req.headers.host) !== normalizeHost(resource.host)) return res.sendStatus(403);
      const origin = req.get('origin');
      if (origin && !allowedOrigins.includes(origin)) return res.sendStatus(403);
      if (origin) res.vary('Origin').set('Access-Control-Allow-Origin', origin);
      res.set({
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Headers': 'Authorization,Content-Type,Accept,MCP-Protocol-Version',
        'Access-Control-Allow-Methods': 'POST,OPTIONS',
        'Access-Control-Expose-Headers': 'WWW-Authenticate,Retry-After',
      });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      if (req.method !== 'POST') return res.set('Allow', 'POST, OPTIONS').sendStatus(405);
      if (!req.is('application/json')) return res.sendStatus(415);
      next();
    },
    limit('mcp-read', 90),
    express.json({ limit: '96kb' }),
    (req, res, next) => {
      if (Array.isArray(req.body)) return res.sendStatus(400);
      if (req.body?.method === 'tools/call' && !actions.reads.has(req.body.params?.name))
        return write(req, res, next);
      next();
    },
    async (req, res, next) => {
      let user = null,
        grant;
      if (req.headers.authorization !== undefined) {
        try {
          const token = /^Bearer ([^ ]+)$/i.exec(req.headers.authorization)?.[1];
          if (!token) throw new Error('Missing bearer token');
          const { payload, protectedHeader } = await jwtVerify(token, keys, {
            issuer: issuerUrl,
            audience: resource.href,
            algorithms: ['RS256', 'ES256'],
            requiredClaims: ['exp', 'iat', 'sub'],
          });
          if (!ALLOWED_ACCESS_TOKEN_TYPES.has(String(protectedHeader?.typ || '').toLowerCase())) {
            throw new Error('Invalid token type');
          }
          grant = validateGrant(payload, clients);
        } catch {
          return res.set('WWW-Authenticate', challenge).sendStatus(401);
        }
        try {
          const clerkUser = await (getClerkUserCached
            ? getClerkUserCached(grant.id)
            : clerkClient.users.getUser(grant.id));
          user = mapAuthenticatedUser(grant.id, clerkUser);
        } catch {
          return res.sendStatus(503);
        }
        if (user.isBanned) return res.sendStatus(403);
      }
      if (requireAuth && !user) {
        return res
          .set('WWW-Authenticate', authChallenge('joinup:read joinup:write'))
          .sendStatus(401);
      }
      const requested = req.body?.method === 'tools/call' && req.body.params?.name;
      if (requested && !actions.guest.has(requested) && !user) {
        const needed = actions.reads.has(requested) ? 'joinup:read' : 'joinup:read joinup:write';
        return res.set('WWW-Authenticate', authChallenge(needed)).sendStatus(401);
      }
      if (requested && !actions.reads.has(requested) && !grant?.write)
        return res
          .set(
            'WWW-Authenticate',
            challenge + ', error="insufficient_scope", scope="joinup:read joinup:write"',
          )
          .sendStatus(403);
      try {
        const server = new McpServer({ name: 'joinup', version: '1.0.0' });
        widgets.register(server, env);
        for (const op of actions.operations()) {
          const read = actions.reads.has(op);
          const oauth = { type: 'oauth2', scopes: read ? ['joinup:read'] : ['joinup:read', 'joinup:write'] };
          server.registerTool(
            op,
            {
              description: descriptions[op] || op.replaceAll('_', ' '),
              inputSchema: actions.schema(op),
              annotations: { readOnlyHint: read, destructiveHint: !read },
              _meta: {
                ...widgets.toolMeta(op),
                securitySchemes: actions.guest.has(op) ? [{ type: 'noauth' }, oauth] : [oauth],
              },
            },
            async (args) => {
              try {
                const data = await actions.invoke(op, args, user, getIo());
                return widgets.result(op, data, args);
              } catch (e) {
                const { code } = actions.error(e);
                const message = op === 'leave_game' && leaveReasons[code];
                return { isError: true, content: [{ type: 'text', text: message ? code + ': ' + message : code }] };
              }
            },
          );
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.once('close', () => server.close().catch(() => {}));
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (e) {
        next(e);
      }
    },
  );
  app.use('/mcp', (err, req, res, _next) => {
    if (res.headersSent) return;
    const status =
      err?.type === 'entity.too.large' || err?.status === 413
        ? 413
        : err?.type === 'entity.parse.failed' || err?.status === 400
          ? 400
          : 500;
    res
      .set('Cache-Control', 'no-store')
      .status(status)
      .json({
        error: status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 400 ? 'INVALID_JSON' : 'INTERNAL_ERROR',
      });
  });
}
module.exports = { mount, validateGrant, extractScopes };
