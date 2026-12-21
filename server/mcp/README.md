# JoinUp roster and MCP rollout

Apply the checked-in Prisma migration to an approved development database before starting this revision. Generate Prisma Client in server/ with Node 24. Keep existing Clerk, Postgres and Redis configuration. No mobile release is required for the claim page. The new manager operations are available through MCP and authenticated POST /api/roster/{operation} with JSON bodies. Their closed Zod schemas live in services/roster.js and services/gameActions.js.

## OAuth resource server (Clerk)

MCP_ENABLED=true mounts stateless Streamable HTTP at `/mcp`. Leave it unset until Clerk OAuth is configured.

Required env vars when `MCP_ENABLED=true`:
- `MCP_PUBLIC_URL`: exact externally visible HTTPS URL ending in `/mcp` (Dev: `https://joinup-dev-api.duckdns.org/mcp`).
- `MCP_ISSUER`: Clerk Frontend API issuer URL (e.g. `https://<your-dev-instance>.clerk.accounts.dev`).
- `MCP_WEB_ORIGIN`: HTTPS web origin for claim/game links (Dev: `https://join-up-app-git-dev-yair-klausners-projects.vercel.app`).

Optional env vars:
- `MCP_JWKS_URL`: defaults to `${MCP_ISSUER}/.well-known/jwks.json`.
- `MCP_CLIENT_IDS`: optional comma-separated client ID allowlist. Omit for ChatGPT / Claude Dynamic Client Registration (DCR) and CIMD.
- `MCP_ALLOWED_ORIGINS`: comma-separated exact browser origins allowed to call `/mcp` directly (e.g. `https://chatgpt.com,https://claude.ai`).
- `MCP_REQUIRE_AUTH`: set to `true` if a client requires an immediate `401` challenge on unauthenticated `initialize` instead of mixed-auth (`noauth` + `oauth2`) tool discovery.

Clerk Dashboard setup (Dev instance):
1. Create two custom OAuth scopes under **OAuth applications -> Scopes**: `joinup:read` and `joinup:write`.
2. Enable **Dynamic Client Registration (DCR)** and/or **CIMD** under **OAuth applications -> Client onboarding / Settings**, and add `joinup:read` and `joinup:write` to the allowed scopes for dynamic clients (or assign them to a pre-registered OAuth app).
3. Register the MCP server URL (`https://joinup-dev-api.duckdns.org/mcp`) under **Agents -> MCP servers** (or enable **Include Audience** + JWT access token format) so Clerk mints short-lived RS256/ES256 `at+jwt` (or `application/at+jwt`) access tokens with `aud` equal to `MCP_PUBLIC_URL`, `sub` equal to the Clerk user ID, `client_id`, `iat`, `exp`, and scopes in `scp` or `scope`.

Discovery endpoints: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, and RFC 8414 fallback `/.well-known/oauth-authorization-server`. Session JWTs are rejected (`typ` must be `at+jwt` or `application/at+jwt`). Never log invitation fragments or authorization headers.

## Workflow

Use tools/list for schemas. Generate a UUID idempotencyKey per intended mutation. An exact retry returns replayed: true. Reusing the key for a different action or payload returns KEY_CONFLICT. Reservations persist even after an error. Re-read state before making another attempt. No cached sensitive response is returned.

1. Resolve friends using find_friends. Use create_game_with_roster with an existing fieldId, title, sport, ISO start with offset, duration in hours, maxPlayers, isFriendsOnly, isOpenToJoin and players such as [{"friendId": "friend-id"},{"name":"Alex"}]. Organizer is included automatically. Names alone never select accounts.
2. Use get_roster for participantId values. create_claim_link reserves one named seat. create_roster_link lets anyone with the link see and choose an unclaimed name. Share only with intended players. Both expire in 24 hours. Issuing a replacement invalidates the previous token of that kind. revoke_claim_link and revoke_roster_link invalidate them independently.
3. Open /claim with the returned fragment, sign in and select a seat. By default the account is linked immediately. Set requireClaimApproval on creation or call set_claim_policy to opt into list_claims and review_claim. Multiple claimants cannot acquire the same seat. An account already on the roster cannot claim a second place. Resolve duplicates manually. Guest names stay in private roster records. Older clients see anonymized guest placeholders.
4. invite_team_editor and invite_manager require an existing registered participant. The invitee checks get_roster and accepts with respond_team_invite or respond_manager_invite. Use generate_teams for random equal-count proposals, then set_teams or swap_players with the returned version. Re-fetch after STALE_ROSTER. Team editing does not convey membership management rights.
5. save_group replaces the caller's private named roster. list_groups, add_group and delete_group operate on that owner's lists. Guest entries remain names, not global identities. copy_roster and duplicate_game recheck friend relationships. Individual player statistics require a linked account.

Before enabling remote traffic, check discovery, a real grant for each connector, and read/write scope separation in a staging tenant. Verify the shared Dev web origin and API origin agree. Disable MCP_ENABLED to remove MCP routes independently of the web claim page.

## Discovery and game lifecycle

Use find_games with a Jerusalem calendar date or inclusive dateFrom and dateTo. startAfter is an inclusive HH:mm lower bound on each matching local day. Only upcoming OPEN games qualify. A latitude and longitude enable distance ordering, and radiusKm additionally excludes unknown or out-of-range locations. Distances are straight-line kilometers. openSpots counts free places for open registration, subtracting confirmed seats and pending waitlist offers. Approval, lottery and eligibility rules still apply when joining. Use openSpotsOnly or minOpenSpots to filter. Rank by available vs full, distance, start, then ID. Continue with nextOffset until null.

An organizer leaving via leave_game must explicitly identify a confirmed successor. To cancel instead, call cancel_game with gameId, confirm set to true and a new idempotencyKey. Cancellation is restricted to the organizer even for admin accounts.
