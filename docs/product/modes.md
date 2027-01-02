# Plan Mode & Trip Mode

**Status:** ACCEPTED (decisions 2026-07-09). Both modes are first-class and equally important. See ADR-0016.

## The principle: one surface, two emphases

Plan mode and Trip mode are **not two apps or two screen sets** — they are the **same four tabs (🏠 Home · 🗺️ Map · 📇 Index · 📅 Day-by-day), re-emphasized** for what you're doing. This keeps faith with the founding rule that _the trip is the only surface_ (ADR-0004). The data is identical; what changes is which actions are foregrounded and how each tab presents.

| Tab            | Plan mode emphasis (before / between days)                                                                                        | Trip mode emphasis (on the ground)                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Home**       | **Prep dashboard**: "trip in 12 days · 6 bookings · 3 gaps to fill · 2 travelers not yet connected." Checklist of what's missing. | **Departure board**: now/next, live countdown, day progress, quick access.                        |
| **Day-by-day** | **Builder**: add days/events, set hard vs soft, times, drag to arrange across days. Editing is the point.                         | **Follow + adjust**: read the day; quick verbs (skip/delay/swap/done/on-way); editing is guarded. |
| **Index**      | **Entry**: add bookings manually (flights/hotels/reservations) → index, link to hard events.                                      | **Reference**: read confirmation codes/documents; works offline.                                  |
| **Map**        | **Research**: search & pin places (Google Places), collect onto the "maybe" shelf.                                                | **Orientation**: "near me now," pinned events, deep-link nav.                                     |

Editing isn't _disabled_ in Trip mode — it's _de-emphasized and guarded_ (hard-event warnings, undo). You can always adjust on the ground; the UI just stops leading with it. **What editing means per mode is defined by the capability tiers below (ADR-0025).**

## Editing: capability tiers (ADR-0025)

An edit's **tier is decided by its blast radius, not by mode**; mode decides _how_ you reach it. This refines "editing is never hard-disabled in Trip mode" (ADR-0016): trip-level building (Tier 3) is _gated_ in Trip mode, but the gate is a one-tap, discoverable switch to Plan — not a dead end.

| Tier                                                            | Contents                                                                                                                                                                                     | Trip mode                          | Plan mode                 |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------- |
| **1 — on-the-ground verbs** (one tap, on the item)              | Soft: Done · Skip · Do-it-now · Delay/Earlier · Swap · Navigate. Hard: Navigate · On-my-way · Delay ±step _(confirm)_ · Done. Maybe-shelf → Schedule onto **today**. Add a quick soft event. | ✅ primary surface                 | ✅ available              |
| **2 — single-item structural** (opens an inline **edit sheet**) | Edit one event's details/exact time · flip one event **hard↔soft** · **Delete** an event · quick-add a **booking** · add a **hard event** · link a booking                                   | 🔓 via sheet, then back to the day | ✅ first-class            |
| **3 — trip-level building** (must be in Plan mode)              | Add/remove **days** · move/reorder events **across days** · bulk arrange · trip **dates / destination / timezone** · **invites** & membership · maybe-shelf **research** · **budget** setup  | 🚫 → "Switch to Plan to do this"   | ✅ the point of Plan mode |

Two deliberate distinctions: **Skip** (Tier 1, reversible — parks to the shelf) vs. **Delete** (Tier 2, destroys); **Schedule-from-shelf** (Tier 1) vs. **build-the-shelf / research** (Tier 3). Hard-event edits in any tier route through the ADR-0011 confirmation gate.

### Day-scope: past and future days (ADR-0029)

Day navigation (the day-strip) is mode-agnostic, so the tiers above aren't the whole story — which **day** you're viewing gates things too, in Trip mode only:

- **Past day:** create/edit/delete/move are locked (no rewriting history); Done/Skip/Navigate stay available (retroactive cleanup is legitimate). The day view carries a visual "you're looking at history" signal.
- **Future day:** everything from the tiers above still works **except Do-it-now**, which only makes sense for today.
- **Today:** unchanged — the full Tier-1/Tier-2 surface.

Plan mode has no past/future distinction; it's the building surface regardless of which day is shown.

### The on-the-ground day view (ADR-0027)

Trip mode's Day-by-day derives a **lifecycle phase** for every event from the real clock (ADR-0026) — never auto-writing status. Past events read as _handled_ without a stored mutation: a departed flight settles as **Passed**; a missed soft plan on today **Slips** to the top ("Slipped — still on?" → **Do it now** / Skip / Pick a time); earlier days' un-acted softs are greyed history. The **shelf is a parking lot**: Skip parks a soft event back onto it (durable, reversible), Schedule places it onto a day, consumed ideas simply stop rendering.

## Plan mode — v1 responsibilities

**Designed to finish level in `mockups/plan-mode-v1.html`** (phone-primary + a two-column tablet builder) — the mode toggle, the prep-dashboard Home, the itinerary **builder** Day view, booking **entry** Index, and **research** Map.

1. **Trip setup + invites** — create the trip (dates, destination, timezone), invite the ~5 via link, each connects their own Google account (ADR-0002).
2. **Itinerary building** — add days and events, mark hard vs soft (ADR-0011), set times, drag to arrange within/across days.
3. **Manual booking entry** — type in bookings → the index; link a booking to a hard event. (Import from a confirmation: ADR-0247.)
4. **Research + "maybe" shelf** — find and pin places, park ideas on the shelf to schedule later.

## Trip mode — v1 responsibilities

Already designed in `mockups/trip-dashboard-v2.html` and `docs/design/design-language.md`: departure-board Home, live now/next, offline index/documents, map "near me," and the change-on-the-fly verbs.

## The mode switch (ADR-0016, refined by ADR-0040)

- **Automatic by date:** the app enters **Trip mode** on the trip's `startDate` and returns to **Plan mode** before the start / after the end. Mode is **derived** from dates + current time — not stored on the trip.
- **Trip mode is a live-window-only state (ADR-0040).** The manual override is **one-directional and window-scoped**:
  - **Inside the trip window** (`today ∈ [startDate, endDate]`): default **Trip**, and the user may toggle to peek at **Plan** (e.g. tweak the plan mid-trip). Session-only, in-memory UI state — not persisted, not synced, so it never changes the trip for anyone else, and a fresh load is always back to auto-derived (no "reset to auto" affordance; there's nothing to reset). Scoped per trip (ADR-0021): switching the active trip doesn't carry a peeked mode over.
  - **Outside the window** (before the start / after the end): **Plan only.** The Trip-mode override is **not offered** and the mode toggle is hidden — Trip mode's now/next surface has no coherent "now" to stand on, and the departure board stays scarce ("the board = the trip is speaking," ADR-0033). The principle: you can always drop _down_ into Plan from Trip, but you can only be _in_ Trip while the trip is live.
- **Location-awareness is deferred:** flipping to Trip mode on _arrival_ (geolocation) rather than by calendar is a nice future upgrade, out of v1 scope.

## Before and after the trip (ADR-0040, ADR-0239)

- **Before the trip (pre-trip):** Plan mode, **prep dashboard** — countdown, bookings, gaps to fill, who's connected. The purpose-built before-the-trip surface (unchanged).
- **After the trip (past trip): a record, not a plan (ADR-0239 §1–§5).** The trip is finished once its last running commitment has ended (ADR-0236), and every surface reads that from the one phase `useMode()` derives. Mode stays Plan and the toggle stays hidden (ADR-0040).
  - **It wears the archive's rose** ([ADR-0240](../decisions/0240-the-archive-is-rose.md)): a rose header band with no drafting grid, the selected day in rose, no day dimmed, and the header anchor saying how long ago the trip was (`לפני · 4 ימים`). The Index, search and a note's full screen wear the same band.
  - **Home is a memory** (ADR-0240 §4). It opens on the trip's cover: the best photograph from what happened, the name, dates and people, the route where the trip moved between cities, and a footer that counts the rows nobody marked, whose `לסמן` asks about them one at a time. Below it, `במספרים` holds up to five figures (places, km flown, the clock's shift, km travelled and walked), each counting only what happened and marking an estimate with `~`. Then `הימים`: a frame for each day something happened, with its picture (or its date where there is none), its name and what it held; a frame opens its day, and the other days are counted under the sheet. Then `ראשונים וטובים`: the first and last thing the trip did (with their times), its longest stop, its fullest day and the day walked furthest. Then `לפי סוג`: every row filtered by kind, each with its day and what became of it; the search at the end of the trip's name finds any of them by title, place or kind. Then `מה כתבנו`: every note, one card per day under the day it is about. Last, `בפעם הבאה`: what the trip skipped and the ideas it never reached, read-only. No prep dashboard, no countdown, no board.
  - **Day-by-day opens on day 1** and is frozen history: no create, edit, delete or move. The header strip marks no empty day as a gap and shows no `יום N/M` progress. Its rows are a record: no soft dash, a settled row marked once by its `היינו ✓` chip (which is also the undo), a skipped row struck through where it was planned, and no violet overlap box.
  - **Settling is the one write** (ADR-0044): `היינו` / `דילגנו` / restore stay open on every day, so stragglers can still be marked.
  - **The Map opens on `כל הימים`**, in one chronological list from day 1. The live trip's help is gone: no location offer, no `קרוב עכשיו`, no locate control, no `ניווט`.
  - **The Index is a record.** Every booking sits in one open list with nothing to manage, the bookings tile names the kinds of booking the trip had, and no list (bookings, documents, tasks, notes) offers to add. A rose `הטיול הסתיים · לקריאה בלבד` banner heads it, with no wash over the tiles.
  - **Tasks outlive the trip only where they are still owed.** The readiness checks retire. A task that fell due before the trip ended reads as never done, in neutral rather than `--miss`, and leaves the tile's overdue count. A task due after the trip (a VAT refund, an insurance claim) keeps its urgency and **keeps notifying**, the exception ADR-0198 now makes for a past trip. Ticking a task stays available.
  - **Sharing is for reading.** The share sheet opens on `רק לצפייה`; the join branch and trip settings say the trip has ended, and the server refuses to mint an invite for it (`INVITE_EXPIRED`).
  - **Trip-settings** admin **rename/delete** stay available (governance, not itinerary building, ADR-0039).
  - **On `/trips`** a finished trip's card is not dimmed.
  - **Not built yet:** taking next time to another trip, the cover on the `/trips` card, the map as a journey, the coming-home beat, share outputs and the anniversary resurface. They are ADR-0239 §6–§9, phased in its [build plan](../planning/2026-09-25-a-finished-trip-is-a-memory-build-plan.md).

## Device note

The app is **phone-primary** (ADR-0017). **Trip mode** is effectively phone-only — in hand, on the ground. **Plan mode** is where **tablet** use is most likely (building the itinerary, entering bookings, and researching are easier with width), so Plan-mode layouts should have a proper tablet treatment, not just a stretched phone column. Desktop is a rare, graceful-minimum case.

## Collaboration note

Both modes are multi-user. In Plan mode, members build the itinerary together (same real-time sync + change-feed as Trip mode — see `../architecture/sync-and-offline.md`). The manual override is the only mode state that's personal; everything else is shared.

## Future direction — keep the design open to enrichment 🔭

A directional idea to **not design ourselves out of** (not v1): the option to **automatically enrich entries from the web / an AI integration** — e.g. pull opening hours, photos, descriptions, local tips, or fill in a booking's details from a confirmation. To keep this door open:

- Treat enrichment as **another pipe** feeding the existing entities (ADR-0004), never a new screen. See `../integrations/overview.md`.
- On `Event` / `Booking` / `MaybeItem`, allow room for enriched fields and a **provenance/source** marker (we already have `source`), so enriched data is distinguishable from user-entered data and can be re-fetched or discarded.
- Keep place references (`placeId`) and free-text separable so an enrichment step has stable keys to hang data on.

This is recorded so v1 modeling stays compatible; no v1 work is implied.
