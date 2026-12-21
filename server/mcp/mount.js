const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const { clerkClient, mapAuthenticatedUser } = require('../utils/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const actions = require('../services/rosterActions');
const descriptions = {
  create_game_with_roster:
    'Create one game. Include the organizer automatically. Use friendId for verified friends or name for an unlinked seat. Duration in hours.',
  get_roster: 'Get participant IDs, invitation flags, teams and the current roster version.',
  add_players: 'Reserve places in one transaction. Never infer a friendId from a name.',
  create_claim_link: 'Issue a 24-hour private link to a single named seat. Replaces the prior link.',
  create_roster_link:
    'Issue a 24-hour shared link exposing unclaimed names. Anyone with the link may select a seat.',
  set_claim_policy: 'Require or disable manager review. By default valid links claim immediately.',
  request_claim:
    'Link the signed-in account to the selected guest seat. Pass the invitation token from the link.',
  generate_teams: 'Propose random teams balanced by size. Call set_teams to apply after user review.',
  set_teams: 'Replace all team assignments using get_roster version. Omitted participants become unassigned.',
  report_field_activity:
    'Report observed crowding from 1 (quiet) to 5 (busy). One report per hour per field.',
  invite_team_editor: 'Invite a registered participant to edit teams only. Requires their acceptance.',
  invite_manager: 'Invite a registered participant to manage the game. Requires their acceptance.',
  send_game_message: 'Send a confirmed message to the group chat for this game.',
};
function validateGrant(payload, clients) {
  if (
    !payload.sub ||
    !clients.includes(payload.client_id) ||
    typeof payload.scope !== 'string' ||
    !payload.scope.split(' ').includes('joinup:read')
  )
    throw new Error('Invalid grant');
  return { id: payload.sub, write: payload.scope.split(' ').includes('joinup:write') };
}
function mount(app, getIo, env = process.env) {
  const resource = new URL(env.MCP_PUBLIC_URL);
  const issuer = new URL(env.MCP_ISSUER);
  const jwks = new URL(env.MCP_JWKS_URL);
  const clients = env.MCP_CLIENT_IDS.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (
    !clients.length ||
    resource.pathname !== '/mcp' ||
    [resource, issuer, jwks].some((u) => u.protocol !== 'https:')
  )
    throw new Error('Invalid MCP configuration');
  const keys = createRemoteJWKSet(jwks);
  const metadata = '/.well-known/oauth-protected-resource';
  const challenge = 'Bearer resource_metadata="' + resource.origin + metadata + '/mcp"';
  app.get([metadata, metadata + '/mcp'], (req, res) =>
    res.set('Access-Control-Allow-Origin', '*').json({
      resource: resource.href,
      authorization_servers: [env.MCP_ISSUER],
      bearer_methods_supported: ['header'],
      scopes_supported: ['joinup:read', 'joinup:write'],
    }),
  );
  const limit = (prefix, max) => createRateLimiter({ prefix, windowMs: 60000, max });
  const write = limit('mcp-write', 15);
  app.all(
    '/mcp',
    (req, res, next) => {
      if (req.headers.host !== resource.host) return res.sendStatus(403);
      const origin = req.get('origin');
      if (origin && !(env.MCP_ALLOWED_ORIGINS || '').split(',').includes(origin)) return res.sendStatus(403);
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
          const { payload } = await jwtVerify(token, keys, {
            issuer: env.MCP_ISSUER,
            audience: resource.href,
            algorithms: ['RS256', 'ES256'],
            typ: 'at+jwt',
            requiredClaims: ['exp', 'iat', 'sub'],
          });
          grant = validateGrant(payload, clients);
        } catch {
          return res.set('WWW-Authenticate', challenge).sendStatus(401);
        }
        try {
          user = mapAuthenticatedUser(grant.id, await clerkClient.users.getUser(grant.id));
        } catch {
          return res.sendStatus(503);
        }
        if (user.isBanned) return res.sendStatus(403);
      }
      const requested = req.body?.method === 'tools/call' && req.body.params?.name;
      if (requested && !actions.guest.has(requested) && !user)
        return res.set('WWW-Authenticate', challenge).sendStatus(401);
      if (requested && !actions.reads.has(requested) && !grant?.write)
        return res
          .set(
            'WWW-Authenticate',
            challenge + ', error="insufficient_scope", scope="joinup:read joinup:write"',
          )
          .sendStatus(403);
      try {
        const server = new McpServer({ name: 'joinup', version: '1.0.0' });
        for (const op of actions.operations()) {
          const read = actions.reads.has(op);
          const oauth = { type: 'oauth2', scopes: read ? ['joinup:read'] : ['joinup:read', 'joinup:write'] };
          server.registerTool(
            op,
            {
              description: descriptions[op] || op.replaceAll('_', ' '),
              inputSchema: actions.schema(op),
              annotations: { readOnlyHint: read, destructiveHint: !read },
              _meta: { securitySchemes: actions.guest.has(op) ? [{ type: 'noauth' }, oauth] : [oauth] },
            },
            async (args) => {
              try {
                const data = await actions.invoke(op, args, user, getIo());
                return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
              } catch (e) {
                return { isError: true, content: [{ type: 'text', text: actions.error(e).code }] };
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
}
module.exports = { mount, validateGrant };
