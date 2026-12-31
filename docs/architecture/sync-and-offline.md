# Realtime, Optimistic Sync & Offline

**Status:** ACCEPTED (T-025; mechanism in ADR-0019). This is the riskiest area to improvise, so it's specified up front. Scope: ~5 members per trip; simplicity over cleverness (ADR-0012).

## Three problems, one design

1. **Realtime:** when one member changes something, the others see it quickly.
2. **Optimistic + undo:** edits feel instant and are reversible.
3. **Offline:** the index/documents/today read with no connectivity; writes made offline sync later.

The unifying primitive is the **`Change`** record. Every **data-plane** mutation produces one; it drives realtime fan-out, the change-feed UI, undo, and offline catch-up. (Scope: the data plane is the collaborative timeline — events, bookings, maybe-shelf, notes, documents. The **control plane** — users, trips, memberships — is plain authenticated CRUD and does **not** produce `Change` records; ADR-0022. It's still in the snapshot, just refreshed rather than streamed.)

**Three invariants underpin everything below (ADR-0019; the third from field report #33, session 245):**

1. **Atomic write.** The entity write and its `Change` insert commit in **one transaction** (`prisma.$transaction`), through a single shared `ChangeService.mutate()`; the WS broadcast happens **only after commit**. A mutation is never logged separately or half-applied.
2. **Monotonic cursor.** `Change.seq` is a strictly-increasing `BigInt`. All catch-up and gap-detection cursor on `seq`, never on timestamps. **It is monotonic, not contiguous, and it is GLOBAL rather than per-trip** (`Change.seq BIGSERIAL`, `schema.prisma`): a write to any trip advances it, so one trip's own changes are `…, 78, 93, 94, 210, …`. Anything that needs "did I miss a change **for this trip**?" must be told, not infer it from arithmetic — see the realtime channel's `prevSeq` below. `sinceSeq` cursoring is unaffected: a `>` comparison only needs monotonicity.
3. **`after` is the ROW, not the request.** A receiving client merges `after` straight into its list (`applyControlChangeToList`), so whatever a `create` omits is simply absent on every device — including the author's, since a client that writes through the offline outbox learns its entity from its own WS echo rather than from the POST response. Recording the input the client sent therefore publishes only what that client already knew and drops every field the server mints: the generated id, `createdAt`/`updatedAt`, `updatedBy`. Half a row does not exist until the write runs, so build `after` from what `apply` returned — `ChangeService.mutate` takes a mapper (`after: toDocumentSummaryDto`) for exactly that, and `mutateMany`'s ops are built after their writes. The one deliberate exception is a marker payload that is not an entity state at all (`{ swept: true }`, ADR-0157 §6).

   **A row states its ABSENT fields as explicit `null`** (2026-09-01). `undefined` does not survive JSON, so a field the server **cleared** would otherwise be missing from the payload and the receiver's merge would keep the stale value — which is a patch pretending to be a row. `null` is the wire's "unset me" and is already understood on the far side by `coerceClearedFields`, in both the memory appliers and the Dexie mirror. `toEventChangePayload` is the worked example.

   **Events were the module that never followed this rule, and it cost a reported defect** (2026-09-01, [ADR-0206](../decisions/0206-a-travel-time-belongs-between-two-points.md) §AX2). `events.service.ts` published `after: input` at all four of its sites, so every field the service DERIVED was invisible to peers: `move` shifts `endsAt` itself to preserve an event's duration and `moveEventSchema` has no `endsAt`, so a peer's drag silently changed that event's LENGTH on every other device — and with it every travel number the day derives from its end. Linking an event to a booking nulls its own place (ADR-0048's authority invariant) and said so to nobody. **If a service derives a persisted value, the change has to carry it** — the mapper form of `after` is how, and a sparse `after` is only safe where the input IS the whole write.

   One consequence to keep in mind when reading `after`: it now carries every field on every change, so **"was this field touched?" is a comparison against `before`, never a presence check.** `describeChange`'s `movedTo` line is the one place that asked it the old way, and a rename narrated as a move until it was corrected.

## Realtime channel

- Transport: **WebSocket** at `WS /trips/:tripId/stream`, authenticated with the session JWT; server verifies membership before subscribing. Membership is re-enforced on revocation, not only at upgrade: removing a member (or deleting the trip) **closes their live socket** server-side (`SyncGateway.disconnectUser`/`disconnectTrip`, ADR-0074) so a removed member stops receiving changes immediately, matching the REST 404 (backend-review B-02).
- On the server, an in-process **per-trip channel manager** keeps the set of connected sockets for each `tripId` and broadcasts to them. Fine for this scale; swap for Postgres `LISTEN/NOTIFY` or a bus only if we ever run multiple API instances.

### Message shapes (server → client)

```jsonc
{ "type": "change", "seq": 412, "prevSeq": 398, "change": { /* Change record, incl. its seq */ } }
{ "type": "presence", "members": [{ "userId": "...", "connected": true }] }
{ "type": "hello", "serverTime": "2026-07-09T18:00:00Z", "latestSeq": 412 }
{ "type": "enrichment", "placeId": "...", "fields": { /* what we know about that place */ } }
```

The client tracks `lastSeq`. A frame is in order when **`prevSeq === lastSeq`**; anything else means frames were missed. `prevSeq` is **this trip's** preceding change, read by the writer inside the transaction that allocated `seq`, under the same per-trip advisory lock — so nothing can insert between the read and the write. It is present on every persisted change and absent only on the ephemeral trip-deletion frame, which carries `seq: 0` and no cursor at all. A `hello.latestSeq > lastSeq` after reconnect also means missed frames.

**Two rules follow, and the second is not optional** (field report #32, session 244):

- **A gap is what the server says it is, never what `seq + 1` implies.** `seq` is global (§2), so an ordered frame for one trip routinely skips numbers. The old test — `seq > lastSeq + 1` — read ordinary live delivery as lost frames the moment a second trip existed. The arithmetic survives only as a fallback for a frame with no `prevSeq`.
- **A delivered change is applied, gap or no gap.** A frame in hand is certain data; the snapshot refetch that reconciles a gap is a network round-trip that is allowed to fail. Discarding the one for the other is how a peer's edit went missing until the screen was remounted: `lastSeq` had already moved past it, so no later gap and no `sinceSeq` replay would ever mention it again. On a gap the client applies the payload, holds its `sinceSeq` cursor at the last **contiguous** change (so a failed resync still replays what was skipped), and resyncs alongside.

Together these are what makes "WS receives, REST writes" safe against a dropped frame.

**`enrichment` is the one message with no `seq`, and that is the point** (ADR-0166 §6). Place enrichment is deliberately **outside the change log**: the row is global with no `tripId`, the server is its only writer, and none of LWW/undo/ordering applies to a value no client authored. So it produces no `Change`, narrates nothing into the change feed, and a receiving client must **neither advance `lastSeq` nor gap-check it** — doing either would make the next real change look like a gap and trigger a needless full resync.

Missing one costs nothing: the value is joined onto the next snapshot. That is what makes a nudge sufficient where a `Change` would have been required — and it is why the fan-out to every trip holding the place is acceptable here (a transient message per trip) where §6 refused it in the change log (N durable rows per fact).

### Client → server

```jsonc
{ "type": "subscribe", "tripId": "..." }   // implicit from the URL; explicit re-subscribe after reconnect
{ "type": "ping" }
```

Writes go over **REST**, not the socket. The socket is for receiving. (Simpler auth, retries, and offline queueing than command-over-socket.) The WS upgrade authenticates via the session cookie (ADR-0020).

## Optimistic updates + undo

1. User acts (e.g. move a soft event).
2. Client applies the change **locally immediately** and shows it.
3. Client sends the REST mutation.
4. On success, server returns the canonical entity + emits a `Change`; the client reconciles (usually a no-op) and other members receive the broadcast.
5. On failure, the client rolls back the local change and toasts.

**Undo (ADR-0019):** scoped to **your own last action** (client-local, via the toast) — no shared/global undo stack, no redo. Undo **appends a new inverse `Change`** (it never rewrites history, keeping `seq` monotonic): for `move`/`update`, PATCH back to `before`; for `create`, delete; for `delete`, re-create from the `before` snapshot (client ids keep the same id, so references survive). Because hard events are guarded, undo never silently resurrects a conflicting commitment.

An **assistant's request** is undone on the server instead, as a whole and by any member ([ADR-0245](../decisions/0245-people-bring-their-own-assistant.md)). `ChangeService` logs an assistant's changes as whole rows for this, including rows deleted by a database cascade, so one assistant write can produce more `Change` records than the service declared.

## Conflict resolution (ADR-0012 / ADR-0019)

- **Soft events:** **row-level, server-authoritative last-writer-wins** — the server stamps `updatedAt = now()`; whichever write commits last wins the whole row. (Not field-level: that needs a per-field clock, i.e. a CRDT, which we don't build.) Two people editing the same block → later commit wins; both actions appear in the change-feed; either is undoable. Concurrent edits to _different_ fields can clobber — accepted at this scale; upgrade path is an optimistic-concurrency `version` column.
- **Hard events:** protected — mutations require `confirm` and are never auto-moved or rippled, so the churny conflict surface is only soft events.
- No CRDT/OT in v1. The `Change` log (`before`/`after`, `updatedBy`, `updatedAt`) is enough to upgrade a specific entity to CRDT-backed later if LWW ever hurts.

## Ripple (suggestion only)

When a soft event moves — earlier or later — the server may return a `rippleSuggestion` describing contiguous/overlapping **soft** events it _could_ shift the same way, with new times. The client shows the amber ripple bar; nothing moves until the user says yes. The walk stops at the first hard anchor in that direction, at the first event that isn't actually overlapping (nothing to resolve), or — backward only — at the first event that's already started (pulling it earlier would rewrite something that's already happened).

Ripple is a suggestion mechanism for soft events, not a conflict-detection mechanism. Whether a nudge (rippled or not) leaves a soft event overlapping a hard anchor is tracked separately: any soft event whose current span overlaps a hard event's span is flagged wherever it renders (Day view row, Home's now-card), independent of the ripple bar and of how the overlap arose — this keeps the guard on hard events (ADR-0011) visible without ever blocking or requiring confirmation on the soft side.

A quick nudge (the `+`/`−` stepper, as opposed to an explicit `date` change) is also guarded against two invariants: it can't move an event to start in the past, and it can't cross out of the event's assigned day — reassigning an event to a different day is a Plan-mode concern (an explicit `date`), not something a ±30-minute tap should do silently. Both reject with a distinct error code (`MOVE_INTO_PAST`, `MOVE_CROSSES_DAY`) surfaced as a toast.

## Offline

### Read (must work with zero connectivity)

- The client mirrors the **whole trip** (events, bookings, documents metadata, maybe-shelf, notes, places, members, practical, place enrichment) into **IndexedDB (Dexie)** on every successful snapshot/fetch/broadcast. A trip is a few hundred small rows — no per-row caching flags (ADR-0018).
- **Place enrichment mirrors with it** and needs nothing special (ADR-0166 §6.3): it rides `snapshotMeta` keyed by `placeId`, exactly as notes and places do, and the images it points at are **same-origin and immutable**, so the service worker caches those like any other asset. An enriched thumbnail therefore survives going offline — which is the whole reason §2 insisted the bytes be ours rather than hotlinked from Commons or Google. It is not in `CACHE_CHANNELS`: that registry is keyed by `EntityType` and driven by a `Change`, and enrichment is neither.
- The **trip list** (`GET /trips`) is mirrored too. It has no per-trip snapshot to fall back on, so without this an offline `GET /trips` failure collapses the all-trips view to empty and — on a cold reopen — bounces the boot trip-resolution to ZeroState (a "lost trip"). `loadTripList()` fetches when online (mirroring the result) and reads the cached copy when the fetch fails; the slow-link stand-in below belongs to its one caller, the `useTripList` hook both readers share.
- **Identity** (the last successful `GET /me`) is cached in `localStorage` so a cold reopen with no connectivity renders signed-in instead of bouncing to `/login` (the boot `refresh` + `/me` both fail offline). This is **identity, not a credential** — the access token stays in memory only (ADR-0020); a genuine auth rejection (a 401 **from the refresh itself**; a 5xx or 429 there is a network failure) still drops to anon and clears the cached identity, keeping only the owner-marked outbox (ADR-0066's amendment).
- The service worker (Workbox) caches the app shell and the document blobs.
- **A rebuilt SW waits, then swaps itself in when nobody is looking** (ADR-0185, superseding ADR-0181 §1). `registerType: 'prompt'` with `skipWaiting: false` makes the swap **atomic**: the new worker parks, the old one keeps serving its own complete precache, and the open page never runs old JS against a precache that has already dropped the chunks it has not loaded yet. That mixed state is what blanked the app after a deploy — the old `assets/*-<hash>.js` are gone from the precache AND from the server, so the next lazy route 404s. `clientsClaim` stays on; with no previous worker there is no old build to disagree with. `lib/useAppUpdate.ts` then takes the parked build at the first moment a reload costs nothing (the tab going hidden, a document nobody has touched yet, or `SW_UPDATE_IDLE_APPLY_MS` of foreground idle) and **never** while an overlay is open or a field is focused, hidden or not. The reload hangs off `navigator.serviceWorker`'s `controllerchange`, **not** the plugin's `onNeedReload` — that one is gated on a workbox-window heuristic that skips it for any tab older than a minute (measured; see the ADR before touching either). The `StatusBanner` is now the exception, not the mechanism: another tab's swap, or a quiet path blocked past `SW_UPDATE_NOTICE_AFTER_MS`. An open tab re-checks `sw.js` every `SW_UPDATE_CHECK_MS`, skipped while offline. `scripts/deploy-swap-check.mjs` verifies all of this against two real builds.
- Opening the app offline renders straight from IndexedDB.
- **Every fallback above is reached by a read FAILING, so every read is bounded** (`lib/deadline.ts`, field reports #20/#22). "Offline" has two shapes and only one of them fails: with no interface at all (airplane mode) `fetch` rejects immediately, but a radio that is **on with no upstream** simply goes quiet — the request neither resolves nor rejects, `navigator.onLine` still says `true`, and the `'offline'` event some environments never fire does not fire here either. A promise that never settles is not an error, so nothing above it can catch it: the cached identity, the cached snapshot and the outbox's queue-instead-of-fail all key on a rejection. `apiFetch` therefore bounds both network phases (`API_TIMEOUT_MS`: headers, then body) and a timeout counts as a **network** error (`isNetworkError`), never an auth one — otherwise the cure for a hang is a sign-out. The local stores that sit in front of the network are bounded for the same reason (`LOCAL_READ_TIMEOUT_MS`): a jammed Cache API or IndexedDB handle wedges a read before it can even fail over. Bounds are sized as _"this is dead"_, never _"this is slow"_. The **token refresh is deliberately exempt** — bounding it converts a slow-but-alive refresh into a sign-out, which is an open product decision, not a default.
- **And a read that is merely SLOW never reaches any of them** (owner report, 2026-09-18: low reception abroad, _"the app takes forever to load if any"_). The bounds above are sized _"this is dead"_ on purpose, so on a link that is alive and crawling they are right to keep waiting — and every fallback in this section keys on a failure that is therefore twenty seconds away, per read, with the boot screen up for all of it. The cure is not a smaller bound: that buys the seconds by **killing** the live read, so a connection that needed eight would never deliver at all. So the three boot reads — identity, the trip list, the trip snapshot — **let the cache answer after `STAND_IN_AFTER_MS` while the live read keeps running** (`standInAfter` in `lib/deadline.ts`). The app is usable from that moment, cued offline exactly as a real offline boot is (`usingCachedSnapshot`), and goes back to online the moment the network says anything: identity and the trip list adopt their live answer whenever it lands, and the trip's catch-up (`/changes?sinceSeq=` off the cached cursor, then the socket) clears the cue via `onReconnected` — the same path an offline boot already used to come back. **A live socket clears it too, and has to** (`onLive`, 2026-09-18): the catch-up swallows its own failure and `onResync` fires only when the server is AHEAD, so a boot that stood in, connected on its first try and had missed nothing had no signal left at all — `navigator.onLine` never flipped and the socket never dropped, so the trip read offline for the rest of the session while fully connected. Every `hello` now fires exactly one of the two: ahead of our cursor is `onResync` (work to do, and the cue stays up until that refetch lands, because the data is still stale), level with it is `onLive` (nothing to fetch, which is precisely why it needs saying). Two rules keep the stand-in honest: it never fires once the live read has answered (a healthy boot shows no cached frame at all), and it never fires on an **empty** cache — `null` for a trip never cached, `[]` for a trip list, both of which are real states that would render an error or a zero state rather than a stale one. The snapshot is the one read **aborted** at stand-in: `TripReady` seeds its state from it once, so a later copy would change nothing on screen and the catch-up is both smaller and already running.

### Write offline

- Mutations made offline are appended to an ordered local **outbox** (IndexedDB) with the entity's **client-generated id** (ADR-0018) and the optimistic local state.
- A queued mutation is also **written through to the Dexie read cache** at enqueue time, so a cold reopen while still offline shows what you just did (an event you added, a trip you renamed, a shelf idea) rather than the pre-edit snapshot. Online writes don't need this — the server's own WS echo runs the cache-apply for them.
- All **shared** state routes through the outbox — the timeline, the **maybe-shelf**, and trip settings/roster (ADR-0039/0042). Server-only actions that have no local entity to reconcile — **joining** a trip, **creating** one, generating an invite — are the exception: they can't be queued and instead disable their controls offline with a note (ADR-0042).
- On reconnect, the client flushes the outbox **sequentially (FIFO)**, halting and retrying on the first hard error. Because the client owns the id, there is **no temp-id→real-id swap**, retries are idempotent (re-POST → unique violation → already-applied), and an offline-created entity can reference another offline-created one immediately.
- The flush is **device-wide** (`flushAllOutbox`, ADR-0042): on `online` (and once on mount, to drain a queue left from a prior session) it flushes **every** trip's queue, not just whichever trip is mounted — so a write made offline syncs the moment connectivity returns, even from the all-trips list or zero-state. Concurrent flushes of the same trip are coalesced so the mounted trip's own reconnect (flush + catch-up + resubscribe) never double-POSTs. (This is flush-while-open; waking a _closed_ app — "background sync push" — is still deferred, below.)
- Conflicts on flush resolve by the same LWW rule; the change-feed reflects the final state; anything surprising is undoable.

### Bootstrap & catch-up

- **Initial load / deep desync:** `GET /trips/:tripId/snapshot` returns the full current trip state **plus `latestSeq`**, read in one transaction (a coherent baseline with one cursor). Sets `lastSeq`.
- **Reconnect within the log:** `GET /trips/:tripId/changes?sinceSeq=<lastSeq>` replays anything missed, then re-subscribe to the socket. (Timestamp cursors are lossy on ms collisions — always cursor on `seq`.) The response is **paged** at `CHANGES_PAGE_LIMIT` rows (shared constant, B-09) so a very old or reset cursor can't stream the whole log in one shot; the client keeps fetching from the last returned `seq` while a page comes back full, then stops on the first short page.

## What we explicitly do NOT build in v1

Peer-to-peer sync, CRDTs, background sync push, and multi-instance realtime fan-out. All deferred; the design leaves the door open for each.
