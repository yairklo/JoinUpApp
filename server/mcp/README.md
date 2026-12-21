# JoinUp roster and MCP rollout

Apply the checked-in Prisma migration to an approved development database before starting this revision. Generate Prisma Client in server/ with Node 24. Keep existing Clerk, Postgres and Redis configuration. No mobile release is required for the claim page. The new manager operations are available through MCP and authenticated POST /api/roster/{operation} with JSON bodies. Their closed Zod schemas live in services/roster.js and services/gameActions.js.

## OAuth resource server

MCP_ENABLED=true mounts stateless Streamable HTTP. Leave it unset until the issuer is configured. Set MCP_PUBLIC_URL to the exact externally visible HTTPS URL ending in /mcp, MCP_ISSUER to the issuer string, MCP_JWKS_URL to its trusted HTTPS JWKS endpoint, MCP_CLIENT_IDS to the comma-separated authorized OAuth client IDs, MCP_ALLOWED_ORIGINS to exact allowed browser origins and MCP_WEB_ORIGIN to the HTTPS site origin for links. Preserve the public Host header at ingress. The web build needs NEXT_PUBLIC_API_URL and the existing Clerk provider. Never log invitation fragments or authorization headers.

Register each connector callback exactly as displayed by the host. Require authorization code and PKCE S256. Discovery is at /.well-known/oauth-protected-resource/mcp. The issuer must return short-lived RS256 or ES256 at+jwt access tokens with the MCP URL as audience, the JoinUp Clerk ID as subject, client_id, iat, exp and a space-delimited scope including joinup:read and optionally joinup:write. If the tenant cannot issue this profile, configure a trusted OAuth issuer federated with Clerk that maps the verified Clerk subject to sub. Do not accept session tokens or a user-supplied subject. The resource server does not provision an issuer or perform client registration.

## Workflow

Use tools/list for schemas. Generate a UUID idempotencyKey per intended mutation. A repeated key returns ALREADY_SUBMITTED or KEY_CONFLICT. Reservations persist even after an error. Re-read state before making another attempt. No cached sensitive response is returned.

1. Resolve friends using find_friends. Use create_game_with_roster with an existing fieldId, title, sport, ISO start with offset, duration in hours, maxPlayers, isFriendsOnly, isOpenToJoin and players such as [{"friendId": "friend-id"},{"name":"Alex"}]. Organizer is included automatically. Names alone never select accounts.
2. Use get_roster for participantId values. create_claim_link reserves one named seat. create_roster_link lets anyone with the link see and choose an unclaimed name. Share only with intended players. Both expire in 24 hours. Issuing a replacement invalidates the previous token of that kind. revoke_claim_link and revoke_roster_link invalidate them independently.
3. Open /claim with the returned fragment, sign in and select a seat. By default the account is linked immediately. Set requireClaimApproval on creation or call set_claim_policy to opt into list_claims and review_claim. Multiple claimants cannot acquire the same seat. An account already on the roster cannot claim a second place. Resolve duplicates manually. Guest names stay in private roster records. Older clients see anonymized guest placeholders.
4. invite_team_editor and invite_manager require an existing registered participant. The invitee checks get_roster and accepts with respond_team_invite or respond_manager_invite. Use generate_teams for random equal-count proposals, then set_teams or swap_players with the returned version. Re-fetch after STALE_ROSTER. Team editing does not convey membership management rights.
5. save_group replaces the caller's private named roster. list_groups, add_group and delete_group operate on that owner's lists. Guest entries remain names, not global identities. copy_roster and duplicate_game recheck friend relationships. Individual player statistics require a linked account.

Before enabling remote traffic, check discovery, a real grant for each connector, and read/write scope separation in a staging tenant. Verify the shared Dev web origin and API origin agree. Disable MCP_ENABLED to remove MCP routes independently of the web claim page.
