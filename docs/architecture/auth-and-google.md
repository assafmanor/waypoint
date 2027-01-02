# Auth & Google Integration

**Status:** ACCEPTED (T-025; architecture in ADR-0020). Google-only sign-in for v1 (ADR-0013); each member connects their own Google account (ADR-0002). Built on a **generalized identity seam** so non-Google login can be added later without migration.

## Two distinct uses of Google

1. **Sign-in (identity):** Google OAuth to authenticate the user and create/lookup their `User`.
2. **API access (data):** additional Google scopes to act on the user's behalf — Calendar push (v1), Gmail read (v1.1). These need **refresh tokens** stored per user.

Keep them mentally separate even though they ride the same OAuth flow.

## Sign-in flow

```
Client → GET /auth/google
  → 302 to Google consent (scopes below)
Google → GET /auth/google/callback?code=...
  Backend: exchange code → Google tokens
           upsert User (by googleSub)
           store/refresh the user's Google refresh token (encrypted)
           issue Waypoint session JWT (+ refresh)
  → redirect back to the app with the session
```

- **Session model (ADR-0020):**
  - **Access token** — 15-min stateless JWT (`sub`, `email`, `iat`, `exp`; **no authz claims**), held **in memory** on the client (never localStorage), sent as `Authorization: Bearer` on API routes.
  - **Refresh token** — opaque random string stored **hashed** in the `Session` table, rotated on every use, revocable. The previous token keeps working until the new one is presented, so a lost reply signs nobody out (ADR-0020 amendment). Lives in an **httpOnly, Secure, SameSite=Lax cookie**; `POST /auth/refresh` and `/auth/logout` use it (logout deletes the row). A stateless JWT alone can't be revoked — hence the server-side `Session`.
- **Single-origin (ADR-0020):** in production the backend host serves the static PWA on the same origin as the API, so the refresh cookie is same-origin (no cross-origin/CSRF gymnastics) and the WS upgrade carries it automatically. **Not Vercel for the frontend** — its serverless layer can't proxy long-lived WebSockets. Ratified in T-021.
- **Trip authorization is not in the token** — checked per request against `Membership` (revoking membership takes effect immediately).

## Scopes

| Scope                                      | When requested                           | Why                                    |
| ------------------------------------------ | ---------------------------------------- | -------------------------------------- |
| `openid email profile`                     | sign-in (v1)                             | identity                               |
| `.../auth/calendar.app.created` (ADR-0248) | when a member enables calendar sync (v1) | one-way push of trip events (ADR-0003) |
| `.../auth/gmail.readonly`                  | v1.1, on demand                          | booking import                         |

Request the minimum at sign-in; **incrementally** request Calendar/Gmail scopes only when the member turns those features on. Don't front-load consent.

## Identity & token storage (ADR-0020)

- **`User`** holds only the person (`id`, `email @unique`, `displayName`, `avatarColor`). No provider fields.
- **`AuthIdentity`** (one per user×provider: `provider`, `providerAccountId`, `refreshTokenEnc?`, `scopes[]`, `@@unique([provider, providerAccountId])`) holds each provider identity **and that provider's OAuth token/scopes**. `enum AuthProvider { google }` — adding email/password (`+ passwordHash`) or another OAuth later is non-breaking, no user migration; `User.email @unique` is the account-linking key.
- Google **refresh tokens** are stored **encrypted at rest** on the `AuthIdentity` (AES-256-GCM; a **separate `TOKEN_ENCRYPTION_KEY`** from documents' `DOC_ENCRYPTION_KEY`).
- Google **access tokens** are short-lived, kept server-side in memory / refreshed as needed. Never sent to the client; all Google API calls happen server-side.
- **`Membership.googleConnected` is dropped** (always true once authenticated). "Can this member sync calendar" derives from their Google `AuthIdentity.scopes`; `Membership.calendarSyncEnabled` remains the per-trip intent toggle.

## Calendar sync (one-way, v1)

- Trigger: event create/update/delete for a member with `calendarSyncEnabled`.
- Action: upsert a corresponding event in that member's Google Calendar via their token. One-way only — we never read the calendar back (ADR-0003).
- Idempotency: the **`CalendarEventLink`** table (`eventId × userId → googleCalendarEventId`, `@@unique([eventId, userId])`) maps trip events to each member's Google calendar event so updates/deletes target the right one.

## Invite / join (ADR-0067)

Distinct from the session tokens above — this is how a non-member gets _into_ a trip. The invite is a **durable, per-trip row** whose short `code` is the credential (superseding the earlier stateless-HMAC-token design; see ADR-0067).

- **`Invite` row (one per trip, `tripId @unique`):** `{ code @unique, createdBy, timestamps }`. The random **8-char base58** `code` (`a–z A–Z 0–9` minus `0 O I l`, ~2⁴⁷ keyspace, case-sensitive) is both the public handle in `/join/<code>` and the grant — join resolves `code → row → tripId` directly. No HMAC token: with a row keyed by a unique random code, the code _is_ the secret and the row's `tripId` is the binding, so invites no longer touch `JWT_SECRET`.
- **`POST /trips/:tripId/invite`** — **get-or-create**: returns the trip's one stable code (mints only if none exists), `{ inviteUrl: "/join/<code>" }`. Repeated calls return the _same_ link.
- **`POST /trips/:tripId/invite/rotate`** — **admin-only** revoke: mints a fresh code in place; the previously shared code stops resolving at once.
- **`GET /invites/:code`** — **public/unguarded** (ADR-0024): returns a minimal preview `{ tripId, tripName, icon?, destination, startDate, endDate, memberCount }` so the join screen can show _which_ trip before you commit (and so an already-member is redirected straight in). `404` on an unknown code, `410 INVITE_EXPIRED` once the trip has ended.
- **`POST /trips/join/:code`** → adds the caller as a `peer` `Membership` (idempotent — rejoining keeps the existing role). The joiner must be **signed in first** (ADR-0024). `403 REMOVED_FROM_TRIP` if they were kicked and not yet allowed back.

**Validity.** A code is live from creation **until the trip's `endDate` passes in the trip's timezone** (checked live) or an admin rotates — no fixed timer, so the link is stable through planning and travel and dies on its own once the trip is over.

**Removal is now durable (removal blocks, ADR-0067).** When an **admin removes another member** (not a self-leave), a `TripBlock (tripId, userId)` row is written in the same transaction as the membership delete; `join` rejects a blocked user. This makes membership removal hold against a still-live link (the earlier stateless invite let a removed member rejoin instantly). **Re-invite** = clear the block: Trip Settings shows a **Removed** section (admin-only `GET /trips/:tripId/blocks`) with an "allow back in" action (`DELETE /trips/:tripId/blocks/:userId`). A determined ex-member can still rejoin under a _new_ Google identity — accepted for an invite-only friends app.

## Assistants signing in to us (ADR-0245)

The reverse direction: here we are the OAuth server and a person's AI assistant is the client. Google still proves who the person is, through the ordinary app session. Assistant tokens work only at `/mcp` and app tokens never do. How it works and why is in [ADR-0245](../decisions/0245-people-bring-their-own-assistant.md); the addresses are in [api-contract.md](api-contract.md).

## Security notes

- OAuth flow: **`state` param + PKCE**; request **`access_type=offline`** (and `prompt=consent` when a refresh token is missing — Google only returns it on first consent), and store the refresh token on first grant.
- Rotate our refresh tokens on use; handle Google token revocation gracefully (clear the `AuthIdentity` token, prompt re-connect).
- **The callback can arrive twice for one code, and the second arrival is not an error** (owner report, 2026-08-06 — a 500 after logging in from Chrome with the PWA installed). An installed PWA **captures in-scope navigations** on Android, so Google's redirect to `/auth/google/callback` is handled by the browser _and_ handed to the app window. The WebAPK shares the browser's cookie jar, so both requests find the same `wp_oauth`, both pass the `state` check, and both redeem the code — which is single-use, so the loser gets Google's `invalid_grant`. That used to escape `AuthController.googleCallback` as an unhandled 500, and since the app window is what the person is looking at, **a login that had succeeded rendered as a crash**. The winner has already set the refresh cookie on that host in the shared jar, so the loser now redirects home like every other unusable callback and lands signed in. The Google reason is still logged in full: a code refused for any _other_ cause looks identical at this seam and must stay diagnosable. Note the diagnostic tell — `prompt=consent` in the failing callback's URL means the **first** exchange had already succeeded, which is what rules out a `redirect_uri`/credential misconfiguration.
- **Refresh-token reuse-detection** (a revoked token re-presented → revoke the chain) is a known hardening, **deferred** for v1 (rotate + logout-deletes only).
- `JWT_SECRET`, `GOOGLE_CLIENT_SECRET`, `DOC_ENCRYPTION_KEY`, and `TOKEN_ENCRYPTION_KEY` come from env (see `.env.example`), never the repo.
- Setup steps for the Google Cloud project are in [../engineering/prerequisites-checklist.md](../engineering/prerequisites-checklist.md).
