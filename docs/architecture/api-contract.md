# API Contract — v1

**Status:** ACCEPTED (T-025). REST over HTTPS + a WebSocket channel for realtime. All request/response bodies validated with the zod schemas in `packages/shared`. JSON, camelCase.

**Validation (ADR-0023):** entity shapes (`Trip`, `Membership`, `TripEvent`, `Booking`, `MaybeItem`, `Place`, `TripSnapshot`, ...) are zod schemas in `packages/shared/src/entities.ts`; their TS types are `z.infer` of those schemas — one shape per entity, not a separate hand-written interface. Requests are validated against `packages/shared` input schemas via the repo's `ZodValidationPipe`; responses on migrated routes are validated/stripped via `nestjs-zod`'s `@ZodSerializerDto`. OpenAPI (`/api/docs`) is generated directly from the same zod schemas via `createZodDto` — no hand-written `@ApiProperty` DTOs to keep in sync.

## Conventions

- Base URL: `/` on the API service (single-origin with the PWA in prod, ADR-0020).
- Auth: `Authorization: Bearer <access JWT>` on protected routes; **`/auth/refresh` + `/auth/logout` use the httpOnly refresh cookie instead** (ADR-0020). Exceptions: `/health` and the auth routes.
- **Authorization:** every trip-scoped route checks the caller's `Membership` for that `tripId`. No membership → `404` (not `403`, to avoid leaking existence).
- **IDs are client-generated** opaque strings (cuid/uuid), validated for format server-side (ADR-0018). Timestamps are ISO-8601 UTC.
- Mutations go through `ChangeService` — entity write + `Change` in one transaction, broadcast post-commit (ADR-0019).
- Errors: `{ "error": { "code": string, "message": string, "details"?: object } }` with appropriate HTTP status — enforced for **every** error by one global exception filter (ADR-0070), including guard 401/404s and mapped Prisma codes (`P2002`→409, `P2025`→404, `P2003`→409). Malformed dates/timezone are a `400 VALIDATION_ERROR`, not a 500 (the shared schema types `date`/`startsAt`/`timezone`).
- Mutations that change shared trip state also emit a `Change` and broadcast it (see [sync-and-offline.md](sync-and-offline.md)).

## Health

| Method | Path             | Auth | Purpose                                                                      |
| ------ | ---------------- | ---- | ---------------------------------------------------------------------------- |
| GET    | `/health`        | none | Liveness (implemented)                                                       |
| GET    | `/health/errors` | none | → `{ count, windowMinutes }`: errors logged lately, a number only (ADR-0246) |

## Auth (detail in auth-and-google.md)

| Method | Path                    | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/auth/google`          | Begin Google OAuth                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/auth/google/callback` | OAuth callback → issue session JWT                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| POST   | `/auth/refresh`         | Refresh session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/auth/logout`          | Invalidate session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/me`                   | Current user + memberships + `push: { vapidPublicKey }` (the server's Web Push capability, `null` when unconfigured — ADR-0197 §7) + `notify: { tasks, obligations }` (the category preferences, ADR-0198 §6) + `map: { liveBuild, archiveVintage }` (which upstream planet build the live map source is serving, and which 30-day vintage of the OFFLINE archives is being cut — ADR-0187 §1 and ADR-0186 §6 amendments). **`notify` is on `Me` and not on `user`**, because `user` is also every co-member's roster row and a preference is nobody else's business                                                                                                                               |
| PATCH  | `/me`                   | `updateMeSchema` (`{ displayName?, avatarChoice?, avatarHue?, preferredCurrency?, notifyTasks?, notifyObligations?, notifyMemories? }`) → `Me`. The three `notify*` flags are plain booleans with no null: unlike a currency there is no "never chosen" to clear back to, because the device's own permission is the opt-in and this only narrows it (ADR-0198 §6). Your own row only, so authorization is implicit and total (ADR-0133). Partial + LWW; `avatarHue: null` **clears** the pick and hands the hue back to the derivation. Deliberately **not** on the data plane: a `Change` is per-trip while a user spans many, so co-members see a new name at their next snapshot (ADR-0133 §8) |
| POST   | `/me/avatar`            | `multipart/form-data`, one `file` part → `Me`. Stores the bytes and sets `avatarChoice: 'upload'`. The type is **sniffed from the bytes** (JPEG/PNG/WebP only) rather than trusted from the part header, and `MAX_AVATAR_SIZE_BYTES` is enforced by the interceptor's stream limit → 413 (ADR-0133 §12)                                                                                                                                                                                                                                                                                                                                                                                            |
| DELETE | `/me/avatar`            | → `Me`. Deletes the blob and lands on the Google photo if there still is one, else `initials` — so the caller never guesses which happened (ADR-0133 §6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Notifications (ADR-0197)

Control plane, beside `/me` rather than under a trip: a subscription belongs to a **person and a device**, and one device is reached about every trip that person is in. Every route needs a Bearer token (the global guard) and nothing accepts a `userId` from the caller.

| Method | Path                               | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/notifications/subscription`      | `createPushSubscriptionSchema` (`{ endpoint, p256dh, auth, userAgent? }`) → `{ id }`. **Upserts on `endpoint`**, which is the row's identity — including `userId`, so the same browser signed in as somebody else _claims_ the row rather than leaving the previous person reachable on it (ADR-0197 §2.3). Returns the row **id**, which the client stores so the device list can mark "this device" without an endpoint ever appearing in a list response |
| GET    | `/notifications/subscriptions`     | → `pushDeviceSchema[]` (`{ id, label, lastSentAt, failing, createdAt }`), newest first. **Carries neither the endpoint nor the raw user-agent**: the first is a bearer capability, the second is noise a screen does not want, and `label` is derived server-side (`deviceLabel` → `iPhone · Safari`). The `select` in `listDevices` is the boundary, so a field added to the model is not added to this response by accident                               |
| DELETE | `/notifications/subscriptions/:id` | → `204`. Revoke a device by id — "I lost that phone". **An id in a path is fine where an endpoint was not**: it is ours, opaque, and useless without the caller's access token. Scoped to the caller's own rows, so a guessed id deletes nothing                                                                                                                                                                                                            |
| DELETE | `/notifications/subscription`      | `deletePushSubscriptionSchema` (`{ endpoint }`) → `204`. **A body, not a path segment**: an endpoint is a URL and a bearer capability, so it has no business in an access log. Scoped to the caller's own rows, and a no-match is a success — the desired state already holds                                                                                                                                                                               |
| POST   | `/notifications/test`              | → `{ attempted, sent }`. **Dev-only**, gated on `isDevAuthEnabled()` (403 otherwise) — the same predicate `validateConfig` refuses to let be true in production. Sends a real push to every device the caller has registered; the only send that exists before the sweep (ADR-0197 §3)                                                                                                                                                                      |

`GET /me` also answers **what this server can do about push**: `push: { vapidPublicKey }`, `null` when no keypair is configured. It rides `/me` rather than a `VITE_` copy so the two halves of the keypair cannot drift, and so a client has the answer before the first gesture that needs it (ADR-0197 §7). Beside it, `notify: { tasks }` carries the category preferences (ADR-0198 §6) — deliberately a sibling of `push` rather than a field on `user`, since that shape is shared with the roster. Both are optional in the schema so a cached `/me` from an older build still parses; an absent `notify` reads as ON, matching the column default.

Beside them, `map: { liveBuild }` answers **which upstream planet build the live map source is serving** (ADR-0187 §1's 2026-08-21 amendment). It is on `/me` rather than in the client bundle because the id names an object upstream deletes after about a week: a pinned one expired and took every label, road and border off the online map while the coarse world layer kept painting. The client builds `GET /map/planet-<build>.pmtiles` from this answer; `null` (no resolvable build, or a `/me` cached before this field) means it draws the coarse world archive as its detail source instead.

`archiveVintage` beside it answers the offline half: **which 30-day vintage of `world.pmtiles` and the trip extracts this server is cutting** (ADR-0186 §6 amendment). A device compares it with the vintage it stored and replaces its copy when it is a vintage behind _and_ older than the window — without it, the first archive a device downloads is the map it keeps forever. The archive URLs are unchanged: the vintage lives in the server's storage key and in the device's metadata, never in the path, so a refresh is the same request and the old bytes answer every read until the new ones are stored.

### Avatar bytes

| Method | Path                         | Response                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/users/:userId/avatar/:key` | The image bytes, served **inline** for a plain `<img src>`. **Unauthenticated by design** — `:key` is an opaque `randomUUID` handed out only inside a `User` DTO, i.e. the same unguessable-capability trust class as the `googleAvatarUrl` this app already hotlinks (ADR-0133 §12). A retired key 404s. `Cache-Control: immutable` for a year, since the key _is_ the blob's id |

The URL is built by `avatarContentPath` in `@waypoint/shared` and reaches clients as
`User.uploadedAvatarUrl` (root-relative — the server has no reliable view of its own
public origin). `users` is in `SERVER_ROUTE_PREFIXES`, which the **service worker** reads
too: without it the PWA would answer an avatar request with the cached app shell.

## Trips

| Method | Path                             | Body → Response                                                                                                                                                               |
| ------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/trips`                         | `createTripSchema` → `Trip` (caller becomes creator + **`admin`** member, ADR-0005)                                                                                           |
| GET    | `/trips`                         | → `Trip[]` (all trips the caller is a member of — multi-trip, ADR-0021)                                                                                                       |
| GET    | `/trips/:tripId`                 | → `Trip` + members                                                                                                                                                            |
| PATCH  | `/trips/:tripId`                 | partial trip → `Trip` (**admin-only**, ADR-0039; `endDate >= startDate` refine, ADR-0023)                                                                                     |
| DELETE | `/trips/:tripId`                 | → `204` (**admin-only**, double-confirm; deletes the trip for everyone — ADR-0039)                                                                                            |
| POST   | `/trips/:tripId/invite`          | → `{ inviteUrl: "/join/<code>" }` (**get-or-create** the trip's one stable invite code, ADR-0067; frontend `/join/:code` shell route)                                         |
| POST   | `/trips/:tripId/invite/rotate`   | → `{ inviteUrl }` (**admin-only** revoke + replace; the old code stops resolving, ADR-0067)                                                                                   |
| GET    | `/invites/:code`                 | **public** → `{ tripId, tripName, icon?, destination, startDate, endDate, memberCount }` (join preview, ADR-0024/0067; `404` unknown, `410 INVITE_EXPIRED` if the trip ended) |
| POST   | `/trips/join/:code`              | `joinTripSchema` (`{ calendarSyncEnabled? }`) → `Membership` (peer join; idempotent; rejoin re-applies the flag; `403 REMOVED_FROM_TRIP` if blocked, ADR-0067)                |
| GET    | `/trips/:tripId/blocks`          | → `RemovedMember[]` (`{ userId, displayName, avatarColor, blockedAt }`; **admin-only**; the "Removed" list, ADR-0067)                                                         |
| DELETE | `/trips/:tripId/blocks/:userId`  | → `204` (**admin-only** re-invite: clear a removal block so they can rejoin the link, ADR-0067)                                                                               |
| PATCH  | `/trips/:tripId/members/me`      | `updateMembershipPrefsSchema` (`{ calendarSyncEnabled }`) → `Membership` (caller's own row only, ADR-0005)                                                                    |
| PATCH  | `/trips/:tripId/members/:userId` | `{ role }` → `Membership` (**admin-only**; promote a peer to `admin`, ADR-0039; no explicit demotion in v1)                                                                   |
| DELETE | `/trips/:tripId/members/:userId` | → `204` (self = leave, anyone; others = admin-only, ADR-0005; **an admin kick writes a removal block**, ADR-0067; last admin leaving auto-promotes another member, ADR-0039)  |

**Trip-settings mutations are data-plane (ADR-0039, partially superseding ADR-0022):** `PATCH`/`DELETE /trips/:tripId`, the member-role `PATCH`, and member removal route through `ChangeService.mutate()` — atomic write + `Change`, WS broadcast after commit, client optimistic + offline outbox — so settings edits are realtime and offline-capable like the timeline. (`PATCH .../members/me` for the personal `calendarSyncEnabled` pref may stay simple CRUD — it is not shared roster state.)

## Events

There is no `Day` resource — events carry `date` (ADR-0018); the client groups by date. Empty days derive from the trip range.

| Method | Path                                    | Body → Response                                                     |
| ------ | --------------------------------------- | ------------------------------------------------------------------- |
| GET    | `/trips/:tripId/events`                 | → `Event[]` (client groups by `date`)                               |
| POST   | `/trips/:tripId/events`                 | `createEventSchema` (incl. client `id`) → `Event`                   |
| PATCH  | `/trips/:tripId/events/:eventId`        | `updateEventSchema` → `Event`                                       |
| POST   | `/trips/:tripId/events/:eventId/status` | `{ status }` → `Event` (done/skipped)                               |
| POST   | `/trips/:tripId/events/:eventId/move`   | `{ date?, startsAt?, sortOrder? }` → `{ event, rippleSuggestion? }` |
| DELETE | `/trips/:tripId/events/:eventId`        | → `204`                                                             |

**Hard-event guard (ADR-0011):** PATCH/move/DELETE on an event with `kind = hard` requires `?confirm=true` (or `{ confirm: true }`); without it the API returns `409 HARD_EVENT_REQUIRES_CONFIRM` with the linked booking info. Ripple never touches hard events.

## Bookings (the index)

| Method | Path                                 | Body → Response                                    |
| ------ | ------------------------------------ | -------------------------------------------------- |
| GET    | `/trips/:tripId/bookings`            | → `Booking[]` (offline-cached client-side)         |
| POST   | `/trips/:tripId/bookings`            | `createBookingSchema` → `Booking`                  |
| PATCH  | `/trips/:tripId/bookings/:bookingId` | partial → `Booking`                                |
| DELETE | `/trips/:tripId/bookings/:bookingId` | → `204` (`?deleteEvents=`, `?confirm=`; see below) |

**Auto-create-on-save (ADR-0047 §1 / ADR-0048):** `createBookingSchema` carries an optional `event` seed (`{ id?, date, startsAt?, endsAt?, endDate?, kind?, icon?, category? }`). When present, the booking and its linked `Event` are written in **one transaction** (two `Change` rows — `booking:create` then `event:create` — via `ChangeService.mutateMany()`). The event's place lives on the booking, so its own `placeId` is null (ADR-0051); `kind` defaults `hard`; `category` falls back to the booking type only when the seed gives none. Re-POSTing the same client ids is idempotent (offline-retry safe). `PATCH` with an `event` seed upserts the linked event the same way.

**Places (ADR-0048):** transport bookings carry `fromPlaceId`/`toPlaceId`; every other type carries a single `placeId` — the two are mutually exclusive (a `400` otherwise). Any place id must belong to the trip (`400` otherwise).

**Delete / unlink (ADR-0047 §3):** `DELETE ?deleteEvents=true` removes the booking **and** its linked event; the default (`false`) **unlinks** — the event survives with `bookingId` nulled, recorded as its own `event:update` `Change` (not a silent FK `SetNull`). The hard-event guard still applies: if a `hard` event depends on the booking, `?confirm=true` is required or the API returns `409 HARD_EVENT_REQUIRES_CONFIRM`.

## Places

Trip-scoped location registry (ADR-0048). Read via the trip snapshot (`places`); written here. Name-only rows are valid ("Place-lite"); the Places picker enriches `googlePlaceId`/`lat`/`lng`/`timezone` on a pick.

| Method | Path                             | Body → Response                                                                                                                |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| POST   | `/trips/:tripId/places`          | `createPlaceSchema` (`{ id?, name, googlePlaceId?, address?, lat?, lng?, icon?, nickname?, category?, aiSummary? }`) → `Place` |
| POST   | `/trips/:tripId/places/search`   | `searchPlacesSchema` (`{ input, sessionToken }`) → `PlacePrediction[]`                                                         |
| POST   | `/trips/:tripId/places/resolve`  | `resolvePlaceSchema` (`{ googlePlaceId, sessionToken?, enrichPlaceId? }`) → `Place`                                            |
| PATCH  | `/trips/:tripId/places/:placeId` | partial → `Place` (manual field edit; Google enrichment goes through `resolve`)                                                |
| DELETE | `/trips/:tripId/places/:placeId` | → `204` (a 404 is idempotent success — an outbox retry of an applied delete)                                                   |

**The four user-authored fields (`name`, `icon`, `nickname`, `category` — ADR-0147 §5, ADR-0166 §18, ADR-0165)** are writable on `POST` and `PATCH` and are the ones `resolve` never touches: `enrichExisting` adopts Google's id/address/coordinates/zone and omits all four, so a name you typed, a glyph you picked, a short label you set and a category you chose survive a re-pick. An **empty** `nickname` is a real value — it is how one is cleared — and is written as `null`. `aiSummary` (ADR-0166 §25) is removed by sending `null`. `PATCH` is where the map's place form lands them, as one diffed request per save.

**Delete (ADR-0157).** One `place:delete` `Change` and nothing else: the referencing rows are the **database's** to update, and it does so silently. Four FKs are `onDelete: SetNull` (`Event.placeId`, `Booking.placeId`/`fromPlaceId`/`toPlaceId`, `MaybeItem.placeId`) — the event keeps its slot and loses its location — and `Note.placeId` is `onDelete: Cascade`, so the place's notes go with it. **Neither writes a `Change` row**, so a client derives both locally off the one delete it receives (the rule ADR-0152 §2 set for the note cascade; `lib/place-refs.ts`'s `clearPlaceRefsForChange` is its twin for the place FKs). An undone delete re-`POST`s the place under its own id — which is why `createPlaceSchema` accepts `rating`/`userRatingsTotal`, the two fields nothing else could restore without a second Place Details call.

**The orphan sweep (ADR-0157 §6).** There is no endpoint for it. `POST /places` and `POST /places/resolve` each end by deleting this trip's places that nothing references, that carry no notes, and that have been untouched for a week — a create is the only moment the table grows, so it is the moment it gets tidied. Each deletion is an ordinary `place:delete` `Change` (so peers and caches stay coherent) carrying `after: { swept: true }`, which marks it as the server's housekeeping rather than the actor's edit; the frontend's change feed skips those. Best-effort: a failed sweep never fails the pick it rides on.

**Google Places proxy (ADR-0108).** `search` and `resolve` are the backend proxy for the Places picker — the server holds the Places key (`GOOGLE_MAPS_SERVER_KEY`), the browser never does. Requests ask Google for **Hebrew names + Israel-biased ranking** (`languageCode=he`, `regionCode=IL`, ADR-0009) — the Hebrew name is returned where Google has one, local/English otherwise, and is cached on the `Place` row at pick time (so it applies to new picks, not already-saved rows). The same applies to the `/destinations` endpoints. Both are behind `MembershipGuard` and a **per-member·trip** rate limit (custom throttler tracker `${userId}:${tripId}`, two windows — a per-minute burst cap and a per-day drip cap, env-tunable; a breach returns the standard `429` + `Retry-After` / `RATE_LIMITED` envelope).

- **`search`** relays Google Autocomplete (New) under the client-minted `sessionToken`; returns flattened `PlacePrediction`s (`{ googlePlaceId, primaryText, secondaryText? }`). Read-only, no spend when the session ends in a pick. `alreadyInTrip` is **not** returned — it's a client-side derivation over the snapshot (ADR-0110 §1).
- **`resolve`** is the terminating enrich-on-pick / create-or-link. **Dedup-before-spend:** a `(tripId, googlePlaceId)` hit returns the cached row with **zero** Google spend; a miss spends one Place Details call (Pro-tier field mask, ADR-0111), resolves `timezone` once via `geo-tz`, and persists via `ChangeService.mutate`. `enrichPlaceId` enriches an existing coordless Place-lite **in place** instead of minting a new row (ADR-0110 §1). Google enrichment is online-only — the offline name-only fallback goes through the `POST /places` outbox path, not here. `rating`/`userRatingsTotal` columns exist but are not populated in Phase 1 (ADR-0111).

## Place enrichment (ADR-0166)

Facts about the real-world place a `Place` refers to — a summary, an image, opening hours — held in the **global** `PlaceEnrichment` table (no `tripId`, no FK to `Place`, §1/§4). **There is no write endpoint and there never will be:** enrichment is out-of-band and server-owned, so no client authors it and it deliberately does not go through `ChangeService` (§6). It is not on the data plane at all.

**Reading it is mostly the trip snapshot's job**, as a server-owned read model keyed by `placeId` (see [Snapshot & change feed](#snapshot--change-feed-adr-0019) below). The one exception is a place the trip does **not** hold — a Google search result — which has no `placeId` to be keyed by, so it is the single enrichment read a client addresses itself.

### A place the trip has not added (ADR-0166 §17)

| Method | Path                               | Body → Response                                                                        |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------- |
| POST   | `/trips/:tripId/enrichment/lookup` | `{ googlePlaceId, name, lat?, lng? }` → `DeliveredEnrichmentFields` (200, may be `{}`) |

- **A POST, and 200 rather than 201.** The identity a matcher needs travels in the body, and asking can start a pass — a question with a side effect. Nothing is created that the caller can address.
- **`MembershipGuard` + `PlacesThrottlerGuard`.** The store is global, so this is the one route where a client names an arbitrary key: it is trip-scoped precisely so the existing membership check applies, and it carries per-member·trip minute/day windows like the paid proxy routes. What the limit bounds here is not our bill but Wikimedia's patience — this is the least selective of the three triggers (§17).
- **It may take a few seconds, and `{}` is a normal answer.** The route runs a pass when the store holds nothing fresh and waits up to 5s for it, then answers with whatever is held — a bound, not a promise: the pass keeps running into the store, so a later ask is instant. An empty payload is the majority case (§11.3), not an error.
- **The identity is client-supplied**, the same trust level `POST /places/resolve`'s `details` has and for the same reason (the Text Search call already returned it). §17.4 records what is new about it — these values feed a **global** row — and why the trade is accepted.

### Enrichment image bytes

| Method | Path                      | Response                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/enrichment/images/:key` | The stored image bytes, served **inline** for a plain `<img src>`. **Unauthenticated by design**, and the easiest such call in the app: these are published Commons files about public places, already served to the world under a free license. `Cache-Control: immutable` for a year, since the key _is_ the blob's id. A deleted or unknown key 404s, which must degrade to the no-image state |

The URL is built by `enrichmentImageContentPath` in `@waypoint/shared`. `enrichment` is in `SERVER_ROUTE_PREFIXES`, which the **service worker** reads too — without it the PWA would answer an image request with the cached app shell, and the offline half of ADR-0166 §2 (enriched thumbnails survive a plane) would silently not work.

**`:key` carries a mandatory `enr_` prefix, and that prefix is the access check.** `common/storage.ts` is one flat keyspace shared with document blobs and uploaded avatars, so without it this `@Public` route would be a way to ask for a document's ciphertext — trip-scoped, encrypted-at-rest content (ADR-0015/0034) that no unauthenticated caller should be handed in any form.

**The type is sniffed from the bytes on the way in and again on the way out** (`common/image-sniff.ts`), never echoed from what Commons declared — a `P18` came back as a PNG under a `.jpg` name in the coverage spike (§12.5). Pinned with `nosniff`, `Content-Disposition: inline` and a `default-src 'none'; sandbox` CSP, exactly as the avatar route is and for the same reason: this is third-party content rendered into an `<img>`.

**No Google-sourced image can ever appear here.** A Google photo name may not be cached at all (§1), so Google's provider policy declares `storable: false` and one guard enforces it (`enrichment.policy.ts`). A GFDL-only Commons file is likewise treated as no image (§12.2) — its attribution terms are heavier than a thumbnail caption can discharge.

## Routes & travel time (ADR-0205)

How long it takes to get from one of a day's stops to the next, held in the **global** `RouteLeg`
table — no `tripId`, keyed on rounded coordinates and mode, one writer (us), never mutated by a
client. Like enrichment above, **it deliberately does not go through `ChangeService`** (§4): a
route is not derived from our data, it is an answer from outside that we would otherwise have to
re-ask, so there is no LWW to arbitrate and no undo to offer. **There is no write endpoint.**

| Method | Path                    | Body → Response                                                    |
| ------ | ----------------------- | ------------------------------------------------------------------ |
| POST   | `/trips/:tripId/routes` | `RouteBatchRequest` → `RouteBatch` (200, or **202** while warming) |

- **A POST, and 200 rather than 201.** A day's coordinates and its modes are a document, not a
  query string, and asking starts a warm — a question with a side effect. Nothing is created that
  the caller can address.
- **Batch-shaped, and it carries a SET of modes** (§6, amended by §Y2). One request per day, not
  one per day per mode: a per-leg endpoint turns one ~1 s matrix call into five and makes the gate
  a client concern, and a **per-mode** endpoint puts a round-trip behind every press of the mode
  control, which ADR-0206 §Z2 forbids by name. `stops` is the day's ordered coordinates (2 to
  `ROUTE_BATCH_MAX_STOPS`), `modes` is every mode wanted for them, `withShapes` asks for geometry.
- **Each leg answers in three buckets, and they cover every mode asked for**: `estimates` (we can
  answer now), `refusedModes` (the gate refused — never coming), `pendingModes` (admitted, not
  computed yet). The **user** must never be able to tell "not computed" from "not computable"
  (ADR-0206 §D4), which is exactly why the **client** must: without the split it either polls
  forever for a refused pair or gives up on a warming one.
- **`202` with `Retry-After` while anything is warming**, ADR-0187's flow, which
  `map-archive-cache.ts` already parses. The body is the same shape either way and always usable:
  a client that ignores the status renders a correct day with fewer numbers in it. Nothing is ever
  built on the request path.
- **The gate runs server-side, before the network** (§3), on `@waypoint/shared`'s `routableLegs`.
  It is not an optimisation: one crow-flies pair over a mode's ceiling returns `400` for an
  **entire** matrix (§Z4), so a client must never be able to cause that. A refusal costs no
  upstream request at all.
- **An absent leg is never an error.** Out of range, out of cluster, still warming, provider down,
  kill switch on — every one of them leaves `formatDistance`'s crow-flies chip standing
  (ADR-0206 §D4). This route has no failure the UI is meant to render.
- **`MembershipGuard`**, like every trip-scoped route. The `tripId` is not decoration: the gate
  needs the trip's own download clusters (ADR-0186 §4) to decide what may be walked.

## Destinations (trip creation)

Trip-agnostic destination lookup for **trip creation** (ADR-0113): there's no trip yet, so these are distinct from the trip-scoped place proxy above — authed by the global `JwtAuthGuard`, **per-user** rate-limited (the shared throttler keys on the actor when there's no `tripId`), and **stateless** (nothing is persisted). Reuse the same `GooglePlacesClient` + `geo-tz`.

| Method | Path                    | Body → Response                                                                       |
| ------ | ----------------------- | ------------------------------------------------------------------------------------- |
| POST   | `/destinations/search`  | `searchPlacesSchema` (`{ input, sessionToken }`) → `PlacePrediction[]`                |
| POST   | `/destinations/resolve` | `resolveDestinationSchema` (`{ googlePlaceId, sessionToken? }`) → `DestinationResult` |

- **`search`** is Autocomplete restricted to geo place types (`includedPrimaryTypes` = locality / administrative-area / country), so a city, region, or whole country resolves — never a business/POI.
- **`resolve`** geocodes the pick into `{ googlePlaceId, name, countryCode?, lat?, lng?, timezone?, candidateZones? }`. `timezone` is the derived default (`geo-tz` on the representative point). `candidateZones` is present only for a **known multi-zone country** (US, Australia, …) — the signal for the creation UI to show the "spans several zones" note and pre-filter the ZonePicker; absent means the single zone is trusted (ADR-0113 §2). The trip is then created with the resolved destination fields (`destinationGooglePlaceId`/`Lat`/`Lng`/`CountryCode`) + the chosen `timezone`.

## Maybe shelf

The shelf is read via the trip snapshot (`maybeItems`), not a standalone list. Scheduling an idea onto a day is done client-side — create the `Event` (`POST /events`, `source: maybe_shelf`) and mark the idea consumed — rather than a dedicated `/schedule` endpoint, so day/time/kind are chosen in the builder's event form.

| Method | Path                                                | Body → Response                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/trips/:tripId/maybe-items`                        | `createMaybeItemSchema` (`{ id?, title, icon?, category?, placeId?, targetDate? }`) → `MaybeItem`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| PATCH  | `/trips/:tripId/maybe-items/:maybeItemId`           | `updateMaybeItemSchema` (`{ targetDate }`, `null` = "someday") → `MaybeItem` — re-aims an idea's pencilled-in day (ADR-0116 §1); never touches `consumed`                                                                                                                                                                                                                                                                                                                                                                                                             |
| DELETE | `/trips/:tripId/maybe-items/:maybeItemId`           | → `204` (remove an idea)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| POST   | `/trips/:tripId/maybe-items/:maybeItemId/consume`   | → `MaybeItem` (marks consumed when scheduled)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST   | `/trips/:tripId/maybe-items/:maybeItemId/restore`   | → `MaybeItem` — the inverse, and the reason it exists is **undo**: an undone schedule owes the server this, or the next resync re-consumes the idea. Idempotent, since an outbox flush can replay it. A dedicated action rather than a `consumed` field on the PATCH, which is ADR-0116 §1's day-aim and writes `targetDate` unconditionally                                                                                                                                                                                                                          |
| POST   | `/trips/:tripId/notes`                              | `createNoteSchema` (`{ id?, title?, body?, url?, category?, eventId?, bookingId?, placeId?, maybeItemId?, documentId? }`) → `Note` — a note needs a **body or a url**, and **at most one host** (ADR-0152 §1/§2). A client-generated `id` makes an outbox retry idempotent, which matters here because one host save can queue several notes                                                                                                                                                                                                                          |
| PATCH  | `/trips/:tripId/notes/:noteId`                      | `updateNoteSchema` (`{ title?, body?, url?, category?, eventId?, bookingId?, placeId?, maybeItemId?, documentId? }`) → `Note` — a **whole-content submit** for the content, so an absent content field clears. The **host fields are the exception: absent means untouched**, and they exist for CONVERSIONS (an idea scheduled, an event parked, an idea booked), not for a user — there is still no host picker (ADR-0152 §5's 2026-08-01 amendment, ADR-0153 §5). A submitted host is scope-checked like a created one                                             |
| DELETE | `/trips/:tripId/notes/:noteId`                      | → `204`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST   | `/trips/:tripId/document-attachments`               | `createDocumentAttachmentSchema` (`{ id?, documentId, eventId? \| bookingId? }`) → `DocumentAttachment` — attach a document the trip already holds to a booking or an event (ADR-0173 §1). **Exactly one host**, where a note's rule is at-most-one: a link with none is a link to nowhere. There is no `placeId` host at all — a place displays an inherited attachment and may never originate one (§4). Idempotent twice over: a duplicate `id` is an outbox replay, and a duplicate `(documentId, host)` is a double-tap; both answer the row that already exists |
| DELETE | `/trips/:tripId/document-attachments/:attachmentId` | → `204` — **detach, which removes the link and never the file** (§1). There is deliberately no `PATCH`: a link has no content, and moving a document from one host to another is a detach and an attach                                                                                                                                                                                                                                                                                                                                                               |

## Documents

| Method | Path                                   | Purpose                                                                                                                                                                                          |
| ------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/trips/:tripId/documents`             | List document metadata                                                                                                                                                                           |
| POST   | `/trips/:tripId/documents`             | Upload (multipart) → encrypted at rest (ADR-0015)                                                                                                                                                |
| GET    | `/trips/:tripId/documents/:id/content` | Decrypted stream to an authorized member                                                                                                                                                         |
| POST   | `/trips/:tripId/booking-imports`       | Confirmations (multipart `file`, up to 8, or `text`) → proposed bookings, and which file each is from. Saves nothing (ADR-0247). `429 AI_DAILY_LIMIT`, `503 AI_UNAVAILABLE`, `422 AI_UNREADABLE` |

## The trip in a calendar (ADR-0248)

| Method | Path                                  | Body → Response                                                                                |
| ------ | ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| PUT    | `/trips/:tripId/calendar-link`        | → `CalendarLink` (any member, their own; made on first ask, the same one after)                |
| POST   | `/trips/:tripId/calendar-link/rotate` | → `CalendarLink` (their own; the old code stops resolving at once)                             |
| GET    | `/cal/:code.ics`                      | **public** → `text/calendar` (`404` for a replaced code, a member who left and an unknown one) |

The code is the credential, and carries the same response headers as a shared itinerary. It is
twice as long as a share code because the cap is loose (120/min per IP): a calendar service reads
many people's links from one address. It lives on `Membership` and is never in `MembershipDto`.

## Itinerary sharing (ADR-0213)

One reconfigurable public link per trip. **Two prefixes, one flow**: `/s/<code>` is a frontend
SPA route (the service worker must keep answering it with the app shell), and
`shared-itineraries` is the backend prefix the page then fetches from. Both are in
`SERVER_ROUTE_PREFIXES` terms exactly once — only the second one is.

| Method | Path                                          | Body → Response                                                                                                                                                 |
| ------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/trips/:tripId/share`                        | → `TripShareConfig` (any member; `404` when not shared — **a read never creates a share**)                                                                      |
| PUT    | `/trips/:tripId/share`                        | `upsertTripShareSchema` → `TripShareConfig` (**admin-only**, idempotent: same input, same code; an optional `scope.category` at Summary makes a list, ADR-0242) |
| POST   | `/trips/:tripId/share/rotate`                 | → `TripShareConfig` (**admin-only**; the previously shared code stops resolving at once)                                                                        |
| GET    | `/trips/:tripId/share/card`                   | → `image/png`, the group-chat card (any member; `204` when there is nothing to draw; 5/min; ADR-0241 §5)                                                        |
| DELETE | `/trips/:tripId/share`                        | → `204` (**admin-only**; the row and its configuration survive, the code stops resolving)                                                                       |
| GET    | `/shared-itineraries/:code`                   | **public** → `SharedItinerary`, or `SharedList` (`status: 'list'`) for a list's code (20/min per IP; `404` for missing, revoked and rotated alike)              |
| GET    | `/shared-itineraries/:code/pdf`               | **public** → `application/pdf`, attachment (`404` for a list; 5/min per IP; `503` + `Retry-After` when the render queue is saturated)                           |
| GET    | `/shared-itineraries/:code/book`              | **public** → the trip book, `application/pdf` attachment: the record at this link's policy (ADR-0241 §6; as `/pdf`, `404` for a list)                           |
| GET    | `/shared-itineraries/:code/documents/:handle` | **public** → the file's bytes, attachment (only a document explicitly selected for THIS active share)                                                           |

**The code is the credential** — the same durable-row technique as the invite (ADR-0067), so
the URL carries no trip id and nothing to verify, and rotating it is one write. The tight
per-IP caps are what stand between an 8-character keyspace and enumeration.

**Authority is asymmetric on purpose.** Every current member may read the configuration,
share the link and request the PDF; only an admin may create, reconfigure, rotate or revoke.
Sharing an itinerary is what the group does; changing what the world can see is not.

**Every public response carries `Cache-Control: private, no-store`, `Referrer-Policy:
no-referrer` and `X-Robots-Tag: noindex, nofollow, noarchive`** — including the app shell
served for a `/s/<code>` navigation, because the code is in the URL being requested. Each
closes a specific hole: a cache that outlives revocation, a `Referer` handing the credential
to whatever map link the reader taps, and a crawler indexing a trip somebody passed to one
person. Public reads are never written to Dexie or Cache Storage.

**Detail is a server projection, never a client concern.** The level decides what is
_queried_ (`backend/src/sharing/sharing.select.ts`), so a column added to `Event` next year
is invisible until somebody names it, and the strict response schema turns naming it wrongly
into a failed request rather than a disclosure. Summary carries no time, address, map link,
travel leg or appendix at all; Full adds those; Everything adds only the sensitive families
explicitly enabled, in a separate appendix rather than inline with the schedule.

**The narrative port takes `SummaryNarrativeInput` and nothing else** — built from
already-projected Summary days, independently of the share level, so no Everything toggle can
widen it. No external model ships; the deterministic fallback is complete, and a public read
never waits on generation.

## Snapshot & change feed (ADR-0019)

| Method | Path                                  | Purpose                                                                                                      |
| ------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| GET    | `/trips/:tripId/snapshot`             | Full current trip state **+ `latestSeq`**, read in one transaction — the initial-load / deep-desync baseline |
| GET    | `/trips/:tripId/changes?sinceSeq=<n>` | Change history since a `seq` (reconnect catch-up). **Cursor on `seq`, not timestamps.**                      |

**The snapshot also carries `enrichments`** (ADR-0166 §6) — what the world knows about the trip's places, **keyed by `placeId`**, as a server-owned read model. The store behind it is global with no `tripId` and no `placeId` (§1), so resolving it to the trip's own ids is the join the server owes the client. Three things about it are deliberate:

- **It is read outside the snapshot's `RepeatableRead` transaction.** Enrichment carries no `seq` and is ordered against nothing, so it takes no part in the `latestSeq` coherence guarantee — holding the app's most contended read open for a second query would buy nothing.
- **Only what we know is sent.** The store's `absent` state (the negative cache's "we looked and there is nothing", §6.4) stays server-side: a surface renders "we know nothing" identically whether we never asked or asked and came back empty (ADR-0167 §6), and a missing key is that state.
- **An image arrives as a URL, never a `blobKey`** — the same move `documentSummarySchema` makes by omitting `fileRef`, so no client knows the content route's shape.

**And `assistantMarks`** (ADR-0245): the items whose latest change an assistant made, so the label survives a reload. A `Change` carries the same thing live as `assistant: { requestId, name }`. The name is the assistant's own and is untrusted text.

## Assistant access (ADR-0245)

- `ALL /mcp` — the address an assistant connects to. `404` while `ASSISTANT_ACCESS` is `off`, `401` with a pointer to sign-in without a live assistant token. App tokens and `DEV_AUTH` never work here. It speaks MCP (`assistant/mcp.service.ts`), both the 2026-07-28 standard and older assistants, and keeps nothing between requests. `429` past the per-person limit (`ASSISTANT_LIMIT_PER_MIN`, `ASSISTANT_LIMIT_PER_DAY`).
  - Read tools (`assistant/read/`): `list_trips`, `get_trip`, `get_day`, `search_trip`, `list_bookings`, `recent_changes`. Every answer names its trip, or asks which one with `needsTrip`. A tool the connection may not use is not listed.
  - Document tools (`assistant/documents/`): `list_documents` and `show_documents` (permission `read`) name tickets, reservations and insurance only, and only when the connection has `documentNamesAllowed`. `add_document` (permission `plans`) saves nothing: it answers with a link to the upload form, whose address carries a `DocumentDraft` (`?tab=index&focus=docs&upload=1&docType=&docName=&forBooking=&forEvent=`).
  - Skills (`assistant/skills/`): `skills/list`, `skills/get` and `resources/read` serve `plan-a-day`, `fill-free-time`, `add-booking-from-email` and `check-trip` as `skill://<name>/SKILL.md`, each only to a connection that has the tools it uses.
- `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/*` — sign-in for assistants, by the OAuth standards rather than our envelope. `404` while access is `off`.
- `GET /me/assistants` → `AssistantConnection[]`, only those that still work, each with how many requests `waiting` for approval disconnecting would cancel. `DELETE /me/assistants/:id` → `204`, effective at once. Both work while access is `off`.
- `GET /me/assistant-requests/:requestId` → `AssistantPermissionRequest`. `POST …/grant` (`GrantAssistantInput`) and `POST …/decline` → `{ redirectUrl }`, to open as a full navigation. One `404` for expired, answered, unknown and started in another browser.
- `GET /auth/google?returnTo=` — takes only `/assistant/permission/:id` and `/assistant/approve/:id`. `chooseAccount=1` makes Google ask which account.
- `GET /me` carries `assistantAccess`, and `PATCH /trips/:tripId` (admin) takes `assistantsAllowed` and `assistantSecretsAllowed`.
- Tools that change flexible plans (`assistant/write/`, permission `plans`): `add_plans`, `change_plans`, `add_ideas`, `change_idea_day`, `add_tasks`, `change_tasks`, `add_notes`, `change_note`, `pin_place`, `change_trip`. An answer names its trip and lists `saved` and `notSaved` items, with `placeOptions` when the person has to pick a place, and carries the `requestId` that undoes the whole call. `undo` takes that `requestId` back. `create_trip` is there too: it answers `destinationOptions` instead when the destination is unclear, and has no `requestId`, because an assistant cannot undo it.
- `GET /me/assistant-approvals/:id` returns an `ApprovalView`; `POST …/:id/approve` and `POST …/:id/decline` answer it and return the view as it now stands, with `200` even when it had expired, changed meanwhile or been answered already. An approved large edit can read `saving`, or `not_saved` with `saved` on each item. A `5xx` means nothing was saved and the request still waits. `404` for someone else's request and for one that never existed, indistinguishably. The assistant's own box answers the same request, and the first answer counts.
- Tools that wait for approval (`assistant/approvals/`, permission `bookings`): `add_bookings`, `change_bookings`, `change_fixed_plans`, `delete_items`. `check_approvals` needs only `plans`, because a large edit of flexible plans waits the same way (`ASSISTANT_FREE_EDITS`). A call that is ready changes nothing and becomes one request: an assistant that can show a form gets `input_required` with the question, any other gets `approvalId`, `link` and `expiresAt`. A call that is not ready asks the person nothing and lists `notReady`.
- `POST /trips/:tripId/assistant-requests/:requestId/undo` takes back everything that request changed: `204`, also when it was undone already. `409 HARD_EVENT_REQUIRES_CONFIRM` (without `details`) when it touches a booking or a hard event, until sent with `?confirm=true`. `409 ASSISTANT_UNDO_UNAVAILABLE` when something was edited since, and nothing is undone. `403` when it renamed or re-dated the trip and the caller is no admin.
- `GET /me/updates` is the updates page: `waiting` (requests that need this person's approval) and `lines`, a week of changes across all their live trips, newest first, already joined into bursts. Built from named fields, never from a `Change`'s `before`/`after`, which hold confirmation codes. An item's `facts` are its preview: each named field's first and last value, or both `null` when it changed but its value is not carried. A line carries `undo` only for an assistant's request.
- Errors: `ASSISTANT_NOT_ALLOWED` (403), `ASSISTANT_APPROVAL_REQUIRED`, `ASSISTANT_APPROVAL_STALE` and `ASSISTANT_UNDO_UNAVAILABLE` (409). None carries trip data.

## Realtime

- `WS /trips/:tripId/stream` — server pushes `change` events (each carrying its `seq`) to connected members; `hello` carries `latestSeq` for gap-detection. Authenticated via the session cookie. Message protocol in [sync-and-offline.md](sync-and-offline.md).
- One message carries **no `seq`**: `enrichment` (ADR-0166 §6), which nudges a client that enrichment landed for a place it holds. It is outside the change log, so a client must not advance its cursor or gap-check on it — details in [sync-and-offline.md](sync-and-offline.md).

## Out of scope for v1

Expense endpoints, flight-status, member location. Kept out per PRD.
