# 0109 — Map tab design: the list-first surface, the Waypoint pin, geolocation UX, and the resolved open questions

**Status:** Accepted (design)
**Date:** 2026-07-23
**Implements the design half of** [0106](0106-maps-and-places-epic-scope-and-phasing.md) (this is session #1 of that ADR's follow-on roadmap — "Design — the Map surface"; scope/phasing there is unchanged, this ADR only fills in the visual/interaction shape and ratifies its recommended-but-open calls) and [0107](0107-per-place-timezones-and-multi-zone-time.md) (§6's editable zone chip is designed here).
**Refines:** [0028](0028-plan-violet-color-budget-dark-ready.md) (spends the map's colour inside the budget — teal = place, amber = time-anchor — and **trims** the "5 pastel category pins" the design-language previously sanctioned), [0087](0087-app-logo-waypoint-marker.md) (the Waypoint marker becomes the literal pin), [0038](0038-icons-and-canonical-category.md) (category is carried by the pin glyph, not a pin fill), [0098](0098-index-landing-and-dedicated-screens.md)/[0100](0100-index-bookings-header-search-redesign.md) (the filter chip/search/mode-accent grammar the tab reuses rather than forking), [0054](0054-ambient-span-events-off-the-day-schedule.md)/[0064](0064-day-transition-entries-and-home-band-trim.md) (the ambient-vs-edge precedent the multi-day-place rule follows), [0006](0006-no-live-location-v1.md) (own-device geolocation IN, member sharing OUT), [0105](0105-loading-states-design.md) (keeps the map palette consistent with the loading-states colours — "amber is an accent, not a ground")

Mockup: [`mockups/map-tab-v1.html`](../../mockups/map-tab-v1.html) — the list-first tab in both modes, all four location states (normal / near-me granted / denied / offline), the pin-anatomy legend, a Phase-6 rendered-map preview, and the ADR-0107 zone chip.

## Amendment (2027-01-02) — before the trip the map opens with nothing on it, and never with two prompts

Narrows session 134 below, from the owner-approved UI audit. The location card and the offline
download ([ADR-0186](0186-the-map-is-ours-and-it-works-on-a-plane.md) §5) could open together and cover
most of the canvas, and both did so on a trip 30 days away.

- **The tab asks for your location by itself only while the trip is live**, in either mode. At home,
  "what's near me" is not the question and every distance is the flight. That includes the silent
  re-request under standing permission. `קרוב עכשיו` and the locate button still ask at any time.
- **The download is offered from 7 days before departure** (`MAP_DOWNLOAD_OFFER_DAYS`) until the
  trip ends. Only the offer waits: an automatic download over Wi-Fi, and the status of one that is
  running or failed, are unchanged.
- **One prompt a visit.** Location goes first, and the download waits for the next visit to the tab.

## Amendment (2026-07-27, session 138) — the tab says what is happening now, and locating you is not sorting you

Two reports from the running app, one root each.

### 1. The Map had no "now", so an event in progress read as still ahead

At 13:54 the board said `עכשיו · עד 14:00` about a 13:00-14:00 lunch; the Map filed the
same place under `מה שלפנינו`. Both were reporting the same event, and they disagreed.

The cause is a second opinion about the clock. `lib/time.ts` owns the app's phase
resolver — `eventPhase` → `upcoming | now | passed`, whose own docstring says it
"mirrors `deriveNow`'s start ≤ at < end window, **so the now-line and the board agree
on 'now'**" — and Home and the Day view both read it. The Map instead derived
`placeBlock`, a **two-state** ahead/behind partition over `isDayUsagePast`. It even
borrowed that function's boundary from `eventPhase` and then dropped the middle state,
so "in progress" collapsed into "ahead". This is ADR-0107 session-102's precedent
exactly: a screen deriving its own answer rather than reading the shared one.

**The Map now reads the shared resolver.** `currentDestination` (`lib/places.ts`,
sibling of `nextDestination`) asks **`deriveNow`** — the board's own function — and
resolves that event's place through the same authority rule. The two surfaces cannot
diverge again without the resolver itself being wrong.

**How it shows, on both halves:**

- **The row** carries an amber `עכשיו` tag — the board's word for the same fact — plus
  the ring the next-stop row already wears. Ordering needed nothing: an in-progress
  13:00 event already sorts first within `ahead`.
- **The pin** carries an amber ring that **pulses**. This is the canvas's **second**
  amber cue, which revises ADR-0121 §6's "exactly one pin ever carries it" to
  **exactly one of each**. Safe, because they are mutually exclusive per pin:
  `eventPhase` reads `now` or `upcoming`, never both, so no pin draws both.
- **Amber for both is inside the budget** (ADR-0028): now and next are both _time_.
  What separates them is **motion, not hue** — and that is the meaning, not a
  decoration: the live one moves, the pending one waits.
- **It is Home's blip, not a new invention.** `wp-board-pulse` (`board.css`) is the
  amber dot beside `עכשיו` on the board; its alpha and 2s period are reused verbatim
  on both the pin and the row's tag dot, so the three surfaces beat together.
- **The resting state carries the cue and the animation only layers on top.**
  `App.css`'s global `prefers-reduced-motion` rule kills every animation with
  `!important`, so a pulse-only treatment would leave "now" with **no** cue at all for
  the people least able to catch a subtle one. Motion off means still marked, just
  still.
- **A stay never says `עכשיו`.** Its span runs to check-out, so an unfiltered window
  would mark the hotel for three days and drown whatever you are actually doing;
  ambient events are filtered before the question is asked, exactly as Home filters
  them. The stay remains the day's backdrop (ADR-0054).
- **Trip mode only**, for the same reason `nextStop` is: a live "now" says nothing
  while you are planning.

### 2. Locating you is not asking to be sorted by distance

The session-134 amendment made the tab offer to locate you on open. That was right, but
it landed on a flag that meant two things at once: `nearActive` drove the distance
chips, the me-dot **and** the list's order. While near-me was reachable only by tapping
the chip that was honest — re-ordering was the point of tapping. Once the tab started
asking for a fix by itself, **the day silently left schedule order the moment
coordinates arrived** — an order changed by a permission state rather than by anything
anyone asked for.

**Split in two, along the line between a fact and an intent:**

- **`located`** — we hold a usable fix. Distance chips and the me-dot follow from this,
  and from nothing else.
- **`sortByDistance`** — an intent, and **only the chip states it**. The chip's job is
  now exactly one thing: order the list nearest-first. Tapping it off restores the
  day's own sequence and **keeps** the distances, because we still know where you are
  and forgetting a fix to undo a sort would be a lie.

This is the same correction as the 2026-07-27 `useSelectDay` amendment one layer down:
an intent has to be stated, not inferred from a value that happens to correlate with it.

## Amendment (2026-07-27, session 137) — a night you are staying is not a night you are past

§5 gave a multi-day stay two prominences: **loud on its edge days**, and on the strictly-middle
days "**only a quiet ambient 'your base' row** (desaturated pin, no amber core, hatched-paper
row), never a loud time-anchored pin". The build spent that as a literal fade —
`saturate(.45) opacity(.8)` on the pin, a `--paper` background and `--muted` name on the row.

**Reversed for the map, at the product owner's call: an ambient night renders at full
strength.** Reported off a real two-night stay — "on ambient days the booking appears faded,
which it shouldn't need to be because it's still active."

The objection is exact, and it is about what the fade _says_. On this tab a desaturated pin
already means something: **behind you** — done, skipped, or simply passed (§6's ladder, and
`.place.skipped` shares the row rule verbatim). A stay you are in the middle of is the
opposite of behind you; it is the most current fact on the day. Spending the same visual on
both made the one place you are guaranteed to return to that night read as finished.

**What still marks a night as ambient is what it lacks, not how loud it is:**

- **No number.** `hasScheduleSlot` requires `prominence === 'edge'`, so a middle night has no
  position in the day's sequence — §6's "a pin with no position in the schedule gets no
  number" is untouched, and it is the whole distinction now. This is also the invariant the
  change must not break: numbering a middle night would renumber every real stop after it.
- **No clock, and no "what happens here".** `dayMeta` returns nothing for an ambient day —
  nothing happens there, and saying the hotel's own name back on the hotel's row is
  repetition. Unchanged.

So the ladder loses a rung it should never have had: `behind` is desaturated, `ghost` is
hollow, `idea` is dashed — and `ambient` is now an ordinary pin that simply has no number.
Prominence stays the ladder; it stops doubling as a claim about time.

**Deliberately unchanged:**

- **ADR-0054 is not overturned.** Its §4 already scopes "ambient" to how a span appears **on
  the day timeline/glance** — backdrop rather than a counted block — and is explicit that
  the axis is orthogonal to commitment. The Day view's ambient band is a teal-tinted card
  (`.day-ambient`), never a faded one, and Home carries no band at all (ADR-0064 §A). The
  fade was a Map-side over-reading of 0054, not something 0054 asked for. Nothing outside
  `screens/map.css` and `ui/domain/map-pane.css` changes.
- **`.place.skipped` keeps the quiet treatment.** It shared one rule with `.place.ambient`
  on the reasoning that both mean "present but not a live commitment". Half of that was
  wrong: a skipped place is handled and not happening (ADR-0117 §4), a mid-stay night is
  happening. The rule splits; skipped is unchanged.
- **The z-order.** `TIER_Z` still ranks ambient below ideas (§6's coincident-pin order).
  A middle night has no position in the day, so it should not outrank something that does —
  and z-order only decides which of two _coincident_ pins you tap. Left as it is; revisit if
  a real trip puts an idea on top of the hotel.

## Amendment (2026-07-27, session 136) — both modes open on the day you're on

§1 makes the day filter **the** mode pivot: "Trip mode pre-selects _today_; Plan mode
pre-selects _all days_", restated in its "All days" bullet and again in
[ADR-0110 §4](0110-maps-and-places-frontend-architecture.md)'s "defaulting by mode
(Trip → today, Plan → all)". The reasoning was that research is a whole-trip activity.
**Reversed, at the product owner's call: both modes open day-scoped.** Reported off the
running app as "it opens filtered to all the days" — on a tab whose header is a day
strip, opening on no particular day reads as the strip having lost its selection.

The pivot itself is not deleted, only flattened: `כל הימים` is still one tap away, it
is still Map-local view state (never the global `?day=`), and Plan still keeps every
other part of its identity. What goes is the mode-dependent **default**.

**The consequence, stated rather than discovered.** Before the trip starts,
`activeDate` is today clamped into the trip range — i.e. **day 1**. So Plan opens on
day 1, which is the right place to start building a trip, but it does mean the tab
never opens on a whole-trip view again. Anyone doing whole-trip research taps the chip
once per visit.

**§1's other consumers are unaffected.** The strip still shows only the today-anchor
with no filled selection while all-days is on, and tapping a strip day still narrows —
now as a stated intent rather than as a side effect of the date changing (see the
ADR-0110 §4 amendment below).

## Amendment (2026-07-27, session 136) — a day is chosen, not merely set

ADR-0110 §4's "tapping any strip day exits all-days" was implemented by watching
`activeDate` **change**. That is not the same rule, and the gap is the case that matters
most: tapping the day you are already on writes the same date, nothing changes, and
all-days stayed on — while the `allScope` suppression had made that very pill look
unselected, so it is the pill you would tap. The strip's most obvious way out of
`כל הימים` did nothing.

So the tap states the intent at the point it happens (`useSelectDay`, composed in
`state/map-scope-state.tsx` beside `useShowPlaceOnMap`): **choosing a day clears
all-days, then sets the date.** The `activeDate`-changed effect stays, because arriving
on a different day from somewhere else (a `daySelectTarget`, a deep link) must still
narrow — but it is now the secondary path, not the mechanism.

## Amendment (2026-07-27, session 134) — the Map tab offers to locate you on open

§6 says geolocation is asked **on intent** and never on tab open, and "Alternatives
considered" rejects asking on open outright. That rejection is narrowed here, at the
product owner's call: **opening the Map tab now offers to locate you.** On a map,
"what's near me now" is the question you arrived with, so requiring a separate chip
tap to express an intent the tab itself expresses is friction, not consent.

What the original rejection was actually protecting is kept in full — its objection
was to "a cold permission prompt with no stated reason", not to the timing:

- **Standing permission → no prompt of any kind.** We ask the device straight away,
  which shows nothing (the browser already holds consent) and simply lights the "me"
  dot up. This was always allowed: §6's own "a fix we already hold needs no second
  prompt". `useGeolocation` gained a `permission` reading off the Permissions API to
  make it decidable **before** asking, which is the whole mechanism.
- **A prompt would appear, or we cannot tell** (Safari has no Permissions API) → our
  **own reason-first card** comes up by itself, stating the on-device promise
  (ADR-0006) before anything touches the device. The OS dialog still only ever
  follows an explicit "אפשר מיקום". So the dark pattern the ADR named — a cold OS
  prompt — remains impossible.
- **Already refused → nothing at all.** A refusal is an answer, not an invitation;
  the chip stays as the way back in, with the retry/instruct rule the session-105
  amendment settled.
- **Once per session.** "לא עכשיו" means not-this-session, not not-this-visit: the
  tab remounts on every tab change, and a card that returns each time is exactly the
  nag §6 exists to prevent. The flag lives on the lifted `MapScopeProvider`, which
  outlives the screen; a reload asks again.

  _**Corrected 2026-09-18 ([ADR-0234](0234-the-map-rotates-and-the-compass-is-the-way-back.md) §9): that flag guards the CARD and nothing else.**
  As built it opened the ladder with `if (locationOffered || offline || nearMe) return`,
  so the second visit to the tab declined the card (right) and declined the **silent
  re-request** in the first bullet with it (wrong) — the me-dot came back only if you
  tapped locate, which is what the owner reported. Consent already given raises no
  dialog, so it is the one case that must not be gated on having asked: the provider
  now also remembers `locationGranted` (a boolean, never a position), written from the
  outcome of a request — set on `granted`, cleared on `denied`, untouched by
  `unavailable`. The first bullet's `permission` reading is **not** sufficient on its
  own, and for the reason the second bullet already names: Safari has no Permissions
  API, so it reports `unsupported` on every mount and the session's own memory is the
  only evidence consent exists._

Reads still never depend on it (§6's other half): the list renders in full with no
location, and offline nothing is offered at all, since you cannot be located anyway.

## Amendment (2026-07-26, session 127) — a place with no day is its own block, and every block says its own name

Reported off the running app: "maybes that aren't in any day still show up as 'in the past' on the place list."

The list never claimed that in words, and that is exactly the mechanism. The session-110 amendment below decided a reference with **no day at all** "still comes last, in neither block" — but the rendering only marks **where a block starts**, so the `מה שמאחורינו` header was the last thing above those rows. A header that marks a boundary and a group that has no header of its own make one block on screen: an undated "someday" idea, and any unscheduled booking, read as things already behind you. Which is the one thing an undated row certainly is not — nothing about it has passed.

**Decision: three blocks, in reading order, and each labels itself.**

1. **`מה שלפנינו`** — ahead of you, unchanged (session 110).
2. **`ללא יום`** — no day at all: a dateless idea, an unlinked booking. It sits **between** the two, which is the honest position: nothing about it has passed (so it is not behind you) and it makes no claim on the near future either (so it cannot lead). Alphabetical among themselves, as before.
3. **`מה שמאחורינו`** — behind you, newest-first, unchanged.

This **revises session 110's "comes last, in neither block"** — the ordering half. That call was made to stop dateless rows floating to the **top** of an all-days list (the session-106 bug); "last" was the cheap way to get them out of the way, and it was never examined against a list that _labels_ its blocks. Between the two groups keeps the session-106 fix intact — an undated row still never outranks today's schedule.

**A one-block list renders no header at all**, which generalizes ADR-0117 §3's rule (the ahead header only earned its row when a behind block existed) instead of adding a second special case beside it: a header exists to mark a boundary, so with nothing to be beside it is pure chrome. The list's blocks are now one named vocabulary (`PLACE_BLOCK` / `placeBlock` in `lib/place-usage.ts`) that both the comparator and the header row read, so a header can no longer claim a row the ordering put somewhere else — the class of bug this amendment is fixing.

**Unchanged:** near-me still labels the whole list `לפי קרבה אליך` and shows no schedule blocks (it is a distance sort; the schedule groups would be describing a different list), and the copy of the two existing headers.

**Rejected: relabel only, leaving the rows at the bottom.** It answers the report literally — the rows would stop sitting under "what's behind us" — while leaving a live "someday" candidate below every stop of a finished week. The position was half the claim.

## Amendment (2026-07-24) — place location on detail/card surfaces: navigate + view, and the interim view target

Implementing Phase 2 (places on existing surfaces) surfaced a scope boundary in §1's row anatomy. That "**one labelled `נווט`, viewing = the row tap**, no second view control" rule is specifically the **Map-tab list row**, where tapping the row _is_ the view affordance (it opens the place detail / Google Maps place). Two other surfaces have **no tap-to-view** — the **day-timeline `EventCard`** (tapping toggles expand) and the **`BookingDetail` sheet** (you are already inside the detail) — so they must expose viewing explicitly. On those surfaces:

- **The place is shown as a location detail** (`BookingDetail`: a `מיקום` fact with the place name/address, matching the other facts), and it carries **two labelled actions: `ניווט` (directions) and `מפה` (view on map)**. This is _not_ the pair §1 rejected — that rejection was of **two unlabelled, confusable glyphs** (eye vs. compass); labelled text actions are unambiguous. The `EventCard` gets the same `ניווט · מפה` pair in its action row; both drop when the event has no mappable place ("no location, no button", the Phase-2 rule).
- **Two long-term fates for the two actions:**
  - **`ניווט` (directions) is a Google Maps deep-link forever** — we never rebuild turn-by-turn navigation (ADR-0106 §F).
  - **`מפה` (view) is INTERIM.** Today it deep-links to the Google Maps place view because we have no map surface yet. **Once the Map tab (Phase 3) / embedded map (Phase 6) ships, `מפה` should focus _our_ in-app map on the place instead of leaving to Google.** Tracked as a TODO in `lib/places.ts` (`mapsPlaceUrl`) and a backlog line; the Phase-2 Google wiring is the stopgap. The list-row `נווט` + tap-to-view of §1 is unchanged.

## Amendment (2026-07-25, session 104) — navigate-to-next on the list is §6's amber ring, not a new control

Building Phase 4b ([ADR-0106](0106-maps-and-places-epic-scope-and-phasing.md) §6) needed a decision this ADR hadn't made: navigate-to-next is specified for the **Home tile**, and §6 allocates "a single amber ring on the **next committed stop**" to the **rendered** map — but Phase 4 ships before Phase 6, so the list needed its own form of that cue.

**Decision: the list form of the ring is a cue on one row, not a second affordance.** The row already carries the labelled `נווט` of §1, so what navigate-to-next adds is **which** row is next: an amber `היעד הבא · <time>` tag in the row's meta line plus a soft amber ring on that row, and the row's existing `נווט` **is** the navigate-to-next action. _(Revised by the session-108 amendment below: the tag dropped its `· <time>` once every row began stating its own time, so it now reads just `היעד הבא`. The rule — one row, one amber cue — is unchanged.)_ Consequences:

- **The one-time-anchor rule of §6 is preserved literally** — exactly one row is ever marked, and amber stays on time (the departure instant), never spent on a second accent per pin.
- **No re-sort.** Re-ordering the list is reserved for near-me (§7); the next stop keeps its place in the day order, so the two Phase-4 halves don't fight over the list's ordering.
- **Trip mode only.** A live "next" says nothing while you are planning, which matches the tab's mode re-emphasis (§2).
- **Phase 6 needs no rework:** the ring moves onto the pin as §6 always intended and the row keeps its tag — the same "Phase 4 is not throwaway" property §7 claims for near-me.

The time renders in the **event's own** display zone (ADR-0107), like every other time in the app, not the trip primary.

## Amendment (2026-07-25, session 110) — two blocks: ahead of you, then behind you newest-first

> **Further amended 2026-07-27 ([ADR-0124](0124-map-filters-scope-facets-and-what-is-left.md) §4): in all-days scope a place is read by the day it is _live_ on, not by its earliest.** The two blocks below are right and unchanged; what was wrong is which of a place's days decided its block. `placeDay` returned `days[0]`, so a single past day classified a place however alive the trip still was with it — the hotel you sleep in **tonight** sat under `מה שמאחורינו` with a desaturated pin from its second night on, and a café visited Tuesday and booked again Thursday read as done. It now resolves the earliest day that is **not** behind you, and its **latest** once they all are (this block reads newest-first, so the day that sinks a place is its last one, not its first) — which makes `behind` mean **every** one of its days is. Day-scoped is unchanged, and **without a clock it is still `days[0]`**: `buildPinOrderIndex` passes none, so ADR-0121 §6's "a tick cannot renumber a pin" is intact.

Session 107 sank what's behind you **to the bottom of its day**. Reported as still wrong, and it was, in two ways:

1. **A bug.** The comparison ordered by **date before** the ahead/behind rank, so the sink only ever operated _within_ one day. In all-days scope the list still opened on the trip's earliest day — last Tuesday above the stop you're heading to this evening. Day-scoped it looked right, which is why it survived three sessions.
2. **A wrong call.** Session 107 kept the sunk block chronological. It should read **newest-first**: the stop you just left is the one you might still want, and the trip's opening day is the least interesting row on screen.

**Decision: the list is two blocks, and the split is the outermost key — above the date.**

1. **Ahead of you** — next and coming up, earliest first, **whatever day it falls on**. Within a day, still the day view's own start-then-`sortOrder` vocabulary, so the two surfaces cannot disagree about a day; a strictly-middle **ambient** stay night still trails, being backdrop rather than schedule (ADR-0054).
2. **Behind you** — **newest first**, by date then instant. No within-day hierarchy applies here: everything in this block is equally done, so untimed and ambient rows stop being ranked and simply trail the timed ones (a row with no clock cannot claim recency).

A reference with **no day at all** still comes last, in neither block.

**Two further revisions of session 107:**

- **It applies in both modes.** Session 107 made it Trip-only, reasoning that Plan drafts the sequence. A list that opens on last Tuesday is wrong while you are planning too, and the mode gate bought nothing — so the clock is now always passed. Plan mode planning a future trip is unaffected: nothing is past.
- **A whole passed day counts as behind you** (`isDayUsagePast` gained `today`). Otherwise an **untimed** event on a finished day floats into the _ahead_ block for want of a clock, which is exactly the class of error this amendment is fixing.

The `כבר היינו` header still labels where the sunk block starts, and now marks a genuine boundary in the all-days list rather than a within-day tail.

## Amendment (2026-07-25, session 109) — in all-days scope the row names its day

Session 108 gave every row its time. Reported straight after: in **all-days** scope a bare `09:00` on a place three days out reads as today. §1's `<time>` was written for a day-scoped list and says nothing about the scope that spans the trip.

**Decision: when the list spans several days, the day leads the same tag** — `מחר · 09:00` — reusing `relativeDay` (ADR-0085: היום/מחר/מחרתיים/אתמול/שלשום, then עוד N ימים / לפני N ימים) in exactly the composition the Index bookings row already uses (`scheduleLabel`'s `join(label, day, time)`). **Day-scoped, nothing changes**: the strip and the scope hint already name the day, so `היום ·` on every row would be pure noise. An untimed event now also gains its day, which it previously had no way to state.

**On crowding, which is the real risk here:** the day shares the **existing** amber tag rather than adding a chip, so the meta line grows in width but not in element count, and it already wraps (`.map-m` is a wrapping flex row). The clock stays a `dir="ltr"` island **inside** the tag, not the whole tag, since the day word is Hebrew.

**Day group headers were considered and rejected**, though they look like the better answer — the all-days list is already day-ordered, `.map-grouphead` already exists, and a header costs zero row width. The flaw is completeness: a place appears **once**, under its earliest day (union semantics, §4). A hotel spanning days 1–4 would sit only in day 1's group, so a "day 3" header would promise "these are day 3's places" and silently omit the bed you're sleeping in. A per-row label makes no such claim — it says when _this place's_ first moment is. Revisit only if the list ever moves to one row per place-day.

`relativeDayLabel(date, today)` was generalized out of `lib/index-bookings.ts` (where it was a private one-off) into `lib/time.ts` beside `relativeDay`, rather than adding a second copy — CLAUDE.md rule 8.

## Amendment (2026-07-25, session 108) — the row meta, built: `<time> · <what>`, and the address demoted

§1 specified the meta line as **`<time> · <what>`** ("18:40 · רכבת לקיוטו") but Phase 3 shipped `address ?? category` — deferred as follow-up (c) because the per-day time overlapped the then-unbuilt timezone display track (ADR-0107). That track is finished, so this is (c), built. The shipped row read `Dimitras, Nicosia, Lefkosia 2058, קפריסין` — true, long, and silent about why the place is on the list.

**What `<what>` is, decided here** (§1 gave an example, not a rule):

- **A bracketed booking's end says which end it is**, in the app's existing per-mode transition vocabulary — take-off/landing for a flight, departure/arrival for surface transport, check-in/out for a stay (`eventTransitionKeys` + `t.glance.transition.*`, ADR-0063). So a row reads `07:15 · המראה`. That is **not** the "bare transition word out of context" §1 forbids: the row names the place, the badge gives the category, and the time is right beside it — the context §1 wanted is already on the row. Rejected the alternative of composing "המראה לקפלאוויק", which needs Hebrew preposition assembly per place name for no added information.
- **Anything else says its title** in display form (`shortTitleText`, so a stored route title shortens instead of printing two full official names).
- **The address is demoted to a fallback**, not deleted: it still carries a row that has nothing scheduled — an unlinked booking or a shelf idea, where nothing happens there _yet_ — and the category label remains the last resort.
- **A strictly-middle stay night says nothing about the event.** Echoing the hotel's own name back on the hotel's row is pure repetition, so it falls through to the address. (Its `לילה N מתוך M` phrasing exists in `t.glance.ambientNight` and would be the natural upgrade; not adopted here to avoid duplicating the day view's stay-night arithmetic.)

**The time renders in that event's own zone** (ADR-0107), per **end**: a departure in its origin, an arrival in its destination. So a flight's two rows read `09:15 · המראה` and `13:00 · נחיתה` — each end's real local clock, never one zone imposed on both.

**Two knock-on simplifications:**

- **The navigate-to-next tag drops its time.** It read `היעד הבא · 17:00`; with the row stating its own time that repeated, so the tag now says only **which** row is next and the meta says when (revising the session-104 amendment's tag content, not its rule).
- **The session-107 `כבר היינו` header now has corroboration.** It was carrying the whole explanation for the reordering because rows showed no time; each row now states its own, so the partition is self-evident and the header is a label rather than the only evidence.

**Mechanics:** `DayUsage` gains `eventId` + `edge` — the derivation only _points_ at the reference owning the day's moment (following whichever won `at` on a merge), so `place-usage.ts` stays clock- and zone-free and the screen resolves what to say and which zone to say it in. `eventEdgeTransition` was added to the existing `lib/transitions.ts` rather than resolving keys at the call site.

## Amendment (2026-07-25, session 107) — on a live surface, what's behind you sinks

Session 106 made the list read in trip order. A screenshot of the shipped result showed that isn't enough on its own: at **14:11**, a day's rows read `Tavernaki Filippos · Avram's Grandson · מערת הקרח בקאטלה` — the two places already visited on top, and the row carrying `היעד הבא · 17:00` **last**. Chronological order is right about the sequence and wrong about the priority: the map is Trip mode's live surface, and the question there is what's ahead.

**Decision: in Trip mode a place whose moment has passed sinks to the bottom of its day**, below everything still ahead of you. _(Superseded by the session-110 amendment above: the split is now the outermost key rather than a within-day tier — it applied only inside a day, so an all-days list still opened on the trip's earliest day — the sunk block reads newest-first rather than chronological, and it applies in both modes. The principle below, and its reconciliation with the day view, stand.)_ The rule is a tier, not a different order — within each tier the day view's start-then-`sortOrder` vocabulary is untouched, so §106's "the map and the timeline cannot disagree" still holds in the only sense that matters: they order the same events the same way. What differs is that the timeline expresses "done vs ahead" with its **now-line** (position = time, [ADR-0043](0043-day-view-now-line-phases-and-archive-chrome.md)) while the list has no time axis to hang one on, so it expresses the same split by partitioning.

The within-day order is therefore: **ahead of you (clocked) → untimed → ambient backdrop → behind you.**

Four specifics:

- **"Behind you" means everything there has ended**, using `eventPhase`'s own boundary (`endsAt ?? startsAt`). An event running 13:00-18:00 is **not** behind you at 14:00 — in-progress is maximally relevant and keeps its chronological lead — and a stay is not behind you mid-stay, only once check-out passes. A place with several references there is behind you only once the **latest** of them has ended.
- **An untimed event outranks a visited one.** Nothing about it says it's done, so it stays above the block that is.
- **The sunk block stays chronological among itself** — same rule, lower tier — so the day reads "what's left, in order" then "what happened, in order" rather than zigzagging.
- **Trip mode only.** Plan mode passes no clock: it drafts the sequence, where "past" says nothing about a trip not yet taken, and reordering under an editor's hands would be actively unhelpful. This matches the mode split navigate-to-next and near-me already use.

**The block is labelled `כבר היינו`**, reusing the near-me group header (`.map-grouphead`). Without it the list would silently reorder as the clock passes each stop, with no on-screen answer to "why is that down there" — the rows carry no time of their own yet. (That gap is the still-deferred follow-up (c), richer `<time> · <what>` row meta; it would make the partition self-evident and is now unblocked.)

A wholly-past day is unaffected: everything is in the same tier, so its order is exactly what it was.

## Amendment (2026-07-25, session 106) — the list's default order is the order the trip happens in

§1 designed the row but never said what orders the rows, and the Phase-3 build filled the gap with `date`, then **place name**. Inside Trip mode's default scope — one day — every place shares that date, so **today's map was alphabetical**. Two things were wrong with that, and the second is why this is an amendment rather than a feature:

1. An alphabetical list of today's places answers nothing — a 20:00 bar can lead a day whose 09:00 stop is at the bottom. The tab's job is "what now / what next"; the order should be the one you will live.
2. **§6's own copy already promised otherwise.** The denied banner reads `מיקום כבוי · הרשימה ממוינת לפי לו״ז` — "sorted by the itinerary" — which was true across days and false within one. Shipped copy was making a claim the sort didn't honour.

**Decision: the default order is the order the trip happens in**, and within a day it reuses **the day view's own vocabulary** rather than inventing a second one — start instant, then `sortOrder` (`buildTimeTree`), with untimed events after the clocked ones exactly as `DayView` renders them. The map and the timeline therefore cannot disagree about the same day. This is the ADR-0107 session-102 lesson applied to ordering: a shared **rule**, not two surfaces each deriving their own.

Three things have no position in a day's schedule and sink, in this order: an **untimed** event (a date, no clock), a strictly-middle **ambient** stay night (backdrop — [ADR-0054](0054-ambient-span-events-off-the-day-schedule.md) puts ambient spans off the day schedule, so it sits below it rather than leading the day on its days-old check-in instant), and a reference with **no day at all** — an unlinked booking or a shelf idea, which a `Booking` carries no time for. That last tier is also a fix: dateless places previously sorted to the **top** of the all-days list, above everything scheduled, because an empty date string compares first. Place name remains the final tiebreak, so the order is total and stable.

Two consequences worth recording:

- **A transport event's two endpoints carry their own moments** — the origin at departure, the destination at arrival — so a flight's ends never tie and always list in travel order. Previously both inherited the departure instant.
- **The instant is absolute, not wall-clock.** On a zone-crossing day the list still reads in the sequence you actually live it, which is what ADR-0107's per-event display zones are _about_ — the zone is presentation, the ordering is the instant.

**No sort control, and no second sort.** Near-me (§7) stays the tab's only ordering toggle; it now falls back to schedule order for ties and unmeasured rows instead of the alphabet. An explicit sort affordance was considered and rejected for now: with the default honest, a picker would add surface without answering a question the two existing orders don't already cover. Commitment-ranked ordering (hard → soft → idea) is the axis a third sort would add, and it is **not** adopted here — the hard/soft grammar already marks commitment on every row (🔒, dashed), so ranking by it would restate what the row already says.

## Amendment (2026-07-25, session 105) — the hard-denied re-enable affordance: retry or instruct, never a fake deep-link

Building Phase 4a hit a §6 decision the web cannot honour. §6 says the denied banner "offers a re-enable affordance that **deep-links to the OS location settings** when the permission is hard-denied." **No such API exists for a web page** — a site cannot open OS or browser location settings, and once a browser has hard-denied a site, no call can re-trigger its permission prompt. A button there would look like it does something and do nothing.

**Decision: the affordance splits by what is actually possible**, using the Permissions API to tell the two cases apart:

- **Still promptable** (permission `prompt`, or a fix that merely failed — no signal, timeout) → a real **"נסו שוב"** that re-requests. This is the common case and the one worth a button.
- **Hard-denied** (permission `denied`) → an **instruction**, not a control: "אפשרו מיקום בהגדרות הדפדפן". Honest about where the switch lives, without pretending we can reach it.

Everything else in §6 stands unchanged: never asked on tab open, the reason-first pre-prompt before the OS dialog, and the list never dead-ended — a refusal only ever costs the sort and the chips.

Two smaller notes from the same build, recorded so the code and the design record agree:

- **The pre-prompt is an inline card, not an overlay.** It explains rather than interrupts, and the list stays usable behind it — so it is outside ADR-0090's `Modal`/`useOverlay` rule, which governs overlays.
- **Offline, `מרחק לא זמין` appears only on rows that were already showing a distance** (near-me on), not on every coord-bearing row as `map-tab-v1.html` renders it. Telling someone a distance is unavailable when they never asked for one is noise; §7's "**any** distance reads…" carries the narrower reading.

## Context

ADR-0106 fixed the Maps & Places scope: one mode-re-emphasized Map tab, picker-first, **list-of-pins before an embedded map**, filters that are pure client-side derivation. It deliberately left the visual and interaction design to a follow-on session (this one) and named the concrete open design questions to resolve here. Nothing about scope, phasing, or the embedded-map direction is reopened — this ADR is the design layer on top of that frame.

Two coordination facts shaped the palette: the loading-states track (ADR-0105) shipped to `main` in parallel and re-affirmed "amber is a time **accent**, never a ground"; and ADR-0028's colour budget (teal = location, amber = time/commitment, violet = plan) is non-negotiable (CLAUDE.md rule 4). The pin design had to land inside both.

## Decision

### 1. The tab is a list, re-emphasized by mode; the day filter is the mode pivot

The Phase-3 surface is: **mode chrome → day-strip → filter chip row → scope/sort strip → the pinned-place list** — we never rebuild navigation (ADR-0106 Decision 3/6).

- **Trip mode pre-selects _today_; Plan mode pre-selects _all days_.** This is the single mode pivot (ADR-0106 Decision 1).
- The chrome follows the mode identity (indigo/dark Trip · light drafting-table Plan) exactly as Home/Day/Index do — mode is readable from the chrome before any content (design-language mode-identity table).
- **Row anatomy — every element earns its place** (no decorative icons/labels): a leading **category badge** (§3); the place **name** + a 🔒 for a hard commitment; a **meta line** that says _what happens here_ in plain terms — **`<time> · <what>`** (e.g. "18:40 · רכבת לקיוטו"), never a bare transition word like "יציאה" out of context — plus the cached **rating** (§9) and an "על המדף" tag for a shelf idea; a **distance chip** (near-me on, §7); and **one labelled trailing action, "נווט"** (directions — the on-the-ground verb; teal = location). **Viewing the place is the row tap** (opens the place detail / Google Maps place), so there is no second "view" control — the earlier eye-icon (view) + compass-icon (navigate) pair is dropped as two unlabelled, easily-confused glyphs. A coordless "Place-lite" row swaps "נווט" for "＋ מיקום" (opens the picker).

**Day scope reuses the _existing_ shared header day strip (`ui/domain/DayStrip`), reconciled — not a bespoke map strip.** The earlier draft of this ADR invented a map-only strip with a "כל הימים" pill; on review of the shipped component that was wrong on both visual and behaviour, and the reconciliation is cleaner:

- **The strip's real, already-shipped rule** is "focus this day, and show it on a day-scoped surface — update _in place_ if you're already on one, otherwise route to the canonical day surface (the Day view)." On the Day view, tapping a day updates the view in place (no navigation); from Home/Index (not day-scoped) it routes to the Day view. It only _looks_ like "the strip always opens the Day view" because the Day view is currently the only day-scoped surface.
- **The Map is simply a second day-scoped surface.** So tapping a strip day **focuses that day on the map in place** — exactly what the Day view already does — and from Home/Index the strip still routes to the Day view, unchanged. Nothing is special-cased for the map; it _joins_ the Day view's behaviour. The strip keeps its real visual verbatim (header chrome; weekday-letter over mono day-number; amber-anchors _today_ + amber/neutral/violet selection in Trip; violet selection + dashed red-number empty-day markers in Plan; **no "all days" cell**).
- **"All days" is a map-local scope**, not a strip state, because the global model tracks exactly **one** active date (a strip can't express "all"). It is a single chip in the map's scope/sort strip ("🗓️ כל הימים", carrying the same `--idx-accent`); tapping a strip day narrows back to that day. Trip defaults to the active date (today); Plan defaults to all. When "all" is active the strip shows only the today-anchor, no filled selection.
- **Implementation note (for the FE-arch session, stated not hand-waved):** today `setActiveDate` _unconditionally_ lands on the `days` tab (ADR-0035 §4). The one required change is to make that context-aware — "if already on a day-scoped tab (Day view **or** Map), set the date and stay; otherwise route to the Day view." A small, contained generalization of an existing rule, not a new mechanism.

### 2. The filter row reuses the Index chip/search/mode-accent grammar — one primitive, not a second

The filter row **is** the `index-bookings-compact-v2` grammar (ADR-0098/0100), extended, not re-copied (CLAUDE.md rule 8; the FE-arch session confirms the extraction of `ChoiceGrid`/`lib/index-bookings.ts` helpers):

- Scrollable **label+count pills**, a **mask-image edge-fade** instead of a hard-clipped chip, a **covering search overlay** (the search icon covers the chip strip in place), and the **mode-tinted selected accent** (`--idx-accent`: neutral ink in Trip, `--plan` violet in Plan — the exact per-mode selection rule ADR-0100 §5 / ADR-0028 already establish; not a new colour rule).
- **Chip facets: type · maybes** (day scope lives on the header strip + the all-days chip, §1 — not a chip). _Type_ = `category` (ADR-0038) — the chips carry the category glyph + count, so filter-by-type and colour-by-type read as one vocabulary. _Maybes_ = places referenced by an **unconsumed** `MaybeItem` (`consumed === false`, per ADR-0106's schema verification) — a dashed pill, matching the soft grammar. "By area" stays deferred to the embedded-map phase (pan/zoom is the honest area filter).
- Every facet is **pure client-side derivation** over the trip snapshot (offline-safe), reading the place-usage index `{ days[], categories[], isMaybe, isScheduled }`. Only live search (Plan-mode research, Phase 5) and the Phase-6 rendered map need network.
- In **Plan mode** the search icon opens Google place research (Phase 5); in **Trip mode** it filters the existing list. One control, two presentations — mirroring the "one shared search core" lean (ADR-0106 open questions, for the FE-arch session).

### 3. The pin is the Waypoint marker (ADR-0087): teal body, glyph = category, amber core = commitment

The pin obeys **"quiet neutral base, loud semantic pins"** (ADR-0106 Decision C) — but the loud part is **the category colour**, restoring the earlier agreement (ADR-0038 §2 / ADR-0028 decorative palette), not the teal-Waypoint pin an earlier draft of this ADR proposed (see the revision note below).

- **Base = a desaturated cool-paper canvas** (the `--screen` neutral the whole app sits on, faint grid, POI clutter dropped), **never flooded with colour.** Keeps ADR-0028's budget intact and matches the ADR-0105 loading-states ground now on `main`.
- **Pin fill = the category colour** — the **5-hue pastel palette** ADR-0038 §2 already defines (`food` / `lodging` / `transit` / `leisure` / `services`, with `sightseeing`/`nature`/`activity`/`shopping` folding into `leisure`, `other`→`leisure`), which ADR-0028 explicitly sanctions as a decorative palette "**never amber or teal**." An **uncategorised** place (all its references have `category = null`) falls back to the neutral `leisure` hue.
- **Category comes from the referencing entity, and events carry it independently of bookings** (ADR-0038): `Event.category` / `MaybeItem.category` are first-class fields, so a **non-booking manual event still colours its pin**; a booked event resolves via `Booking.type → category`. When a place is referenced by more than one category, the pin takes the **most-committed reference's** category (same tiebreak as §4).
- **Commitment is the hard/soft _grammar_, not a colour** (ADR-0011/0028): **hard** → solid fill + a 🔒 micro-cue; **soft scheduled** → solid fill; **maybe-only idea** → dashed/lightened (soft grammar); **ambient base** (mid-stay lodging, §5) → muted/desaturated; **coordless "Place-lite"** → a hollow dashed ring (listed, not navigable until the picker enriches it, ADR-0106 verification point 5).
- **Two form factors, one colour system:** in the **list** the pin is a **regular rounded category badge** (a map teardrop-to-the-side reads wrong in a list); on the **embedded map** it is a **category-coloured teardrop whose tip points straight down** onto the location.
- **Amber and teal keep their budget roles, off the pin fill:** **teal** = location _affordances_ (the near-me chip, distance chips, the "נווט" button); **amber** = time — the route **ETA** ("when do we leave", ADR-0106-D) and a single **amber ring on the next committed stop** on the rendered map (one time-anchor cue, not on every pin). The blue "me" dot stays an OS-map convention outside the budget.

**Revision note (supersedes this ADR's own first draft):** the first draft made the pin the teal ADR-0087 Waypoint marker with the category as a glyph and an amber commitment core. That contradicted the **earlier, still-standing** agreement that pin colour is category-driven (ADR-0038 §2; ADR-0028's decorative palette; the original design-language "5 pastel category colours"), and it put teal on every pin, diluting teal-as-signal. Reverted to category colour here. The Waypoint marker remains the **brand/logo** (ADR-0087) and the pin **shape** heritage; it is not the pin's colour. This also **revises ADR-0106 Decision C's** "teal = location on the pins" to "category colour on the pins; teal/amber stay for affordances/time" — annotated there.

### 4. Multi-facet place → union semantics, coloured by most-committed reference (ratified)

ADR-0106 Decision 4 recommended this; it is **ratified here.** A place referenced by more than one entity shows under **every** filter facet it matches (a place that is both a scheduled event and an unconsumed maybe appears under both its type filter **and** the maybes filter). "Colour-by-most-committed" now governs **which category colours the pin** when the references disagree: the most-committed reference wins (`hard > soft > idea`), and the hard/soft grammar (§3) reflects that same top reference. In the mockup, `% Arabica` is both `food` and a `maybe` and renders with the food hue in the idea (dashed) grammar.

### 5. Multi-day place under the day filter → edge-loud, middle-ambient (follows 0054/0064)

The open question ("surface on every span day vs. edge days only") resolves to **neither extreme, following the 0054/0064 ambient-vs-edge precedent exactly:**

- On its **arrival / departure (edge) days**, a multi-day lodging place appears as a **normal loud pin/row** — the check-in / check-out edge, a real anchored moment (the direct analogue of ADR-0064's per-day transition entry on edge days).
- On its **strictly-middle days**, it appears **only as a quiet ambient "your base" row** (desaturated pin, no amber core, hatched-paper row), **never a loud time-anchored pin** — the analogue of ADR-0064's backdrop-strip-on-middle-nights (the middle days show context, not a commitment you "go to").

So a multi-day place _is_ present on every span day (you can always find your hotel), but its **prominence is edge-vs-ambient**, not uniform — which is the honest reading of the day filter ("what's anchored to _this_ day"). This keeps the map consistent with how the day view and glance already treat the same booking.

### 6. Geolocation is just-in-time and never blocks reads (ADR-0006 own-device)

- **Never asked on tab open.** The tab renders fully — list, filters, deep-links — with **zero** location. The permission is requested **only on intent**: tapping the "קרוב עכשיו" (near me now) chip, behind a **one-line pre-prompt** that states why and that the location stays on-device and is not shared with the group (reinforcing ADR-0006's own-device-IN / member-sharing-OUT line).
- **Granted** → distance chips appear on coord-bearing rows and the list gains a "לפי קרבה" sort (§7).
- **Denied / unavailable** → the list **stays on its default sort** (today/relevance), distance chips are simply absent, a quiet dismissable banner explains ("מיקום כבוי · הרשימה ממוינת לפי לו״ז") and offers a re-enable affordance that deep-links to the OS location settings when the permission is hard-denied. Nothing is dead-ended; near-me is strictly additive.

### 7. "Near me now" without a rendered map (Phase 4 ships before Phase 6)

Because Phase 4 (near-me) lands before Phase 6 (the rendered map), "near me now" is presented **without any spatial "me" dot**:

- It is a **re-sort of the list plus per-row distance chips** ("90 מ׳", "1.1 ק״מ", teal — location), under a "לפי קרבה אליך" group header. There is no map to place a dot on, so proximity is expressed numerically and by order.
- **Only coord-bearing places participate**; coordless "Place-lite" rows sink to the end with no distance (they can't be measured until the picker enriches them).
- **Offline** degrades this honestly: the list desaturates, the near-me chip is hidden (you can't re-locate offline), and any distance reads "מרחק לא זמין" rather than a stale number, under the "last saved locations" banner (the offline grammar the design-language already prescribes for the map).
- When Phase 6 lands, the **same sort** simply gains the spatial "me" dot on the rendered map; the list treatment is unchanged, so Phase 4 is not throwaway.

### 8. Places & timezones in the authoring forms — one place vs. two places

The picker + zone chip are designed **in the forms**, not just on the map (they gate the whole epic — ADR-0106 Phase 1 — and ADR-0107 rides them):

- **One `PlacePicker` field in every place slot** (Google Autocomplete + session tokens): EventForm location, booking location, transport origin/destination, maybe-item. A **selected** place shows its category badge + address; an **empty** field shows the search affordance; a **name-only** save is the offline "Place-lite" fallback (no coords/zone until picked).
- **One place (event / single-location booking):** one picker field + the WhenField carrying **one zone chip** — a **one-tap-correctable** `🕐 19:30 · טוקיו ▾` (ADR-0107 §6: "sensibly defaulted, trivially fixable," never silently authoritative on the boundary cases). The chevron is a real SVG caret, not a raw `▾` glyph (design-language "emoji are content, icons are UI").
- **Two places (transport):** an **origin** + a **destination** picker field, and the WhenField carries **two zone chips** — origin on the start time, destination on the end, with the cross-zone `+1` tag: `23:00 · תל אביב ▾ ← 18:00 +1 · טוקיו ▾` (ADR-0107 §3/§8, the asymmetric transport case).

### 9. Ratings are pulled into Phase-1 cached enrichment (small scope addition)

ADR-0106 deferred place enrichment ("hours, photos, descriptions — a vNext pipe") but never named **rating**, which is materially cheaper: `rating` (+ `userRatingsTotal`) come back on the **same Place Details response** the picker already makes at pick time, so they cache on the `Place` row exactly like coords/address (ADR-0048 "the row is the cache") — no extra call, no per-view cost, offline-safe to re-read. They are high-value for the research/maybe flow (Plan mode: "4.7★ — worth a slot?"). **Decision:** include `rating`/`userRatingsTotal` in Phase-1 enrichment; keep hours/photos/descriptions deferred to the vNext pipe. Shown as a small `★ 4.6` meta tag (the star glyph carries it; not a semantic hue). Recorded in ADR-0106's scope + the backlog.

### 10. How the Phase-6 embedded map joins the list-first view

> **Two structural findings from [ADR-0121](0121-embedded-map-phase-6-design.md) belong to this section** (its §5): the Map tab **has no layout to hang the split on** — `.map-screen` sets only accent tokens and every screen renders inside `AppShell`'s scrolling `.body`, so the tab must opt out via a shell-level full-bleed body modifier, with the filter/sort rows becoming the split's fixed header and the sheet clearing `.nav` + `--safe-bottom`; and the map div must be sized to the **visible** area rather than sitting full-bleed behind the sheet, because the Maps JS API renders Google's required attribution at the bottom-left of the map div and a peeking sheet would obscure it (which also makes §6's fit-to-bounds honest).
>
> **Designed in full 2026-07-26 by [ADR-0121](0121-embedded-map-phase-6-design.md)** (+ [`mockups/map-embedded-v1.html`](../../mockups/map-embedded-v1.html)) — the session this ADR deferred it to, after the API/pricing reconfirmation it required. The vision below is unchanged and now concrete: **three snap heights** (peek / half / full) with the segmented toggle as a shortcut to the two extremes of the same axis, the sheet **always peeking** (the list is the only view that works offline and the only one that can hold a coordless place), and the sheet + toggle as **view state, not a back layer** — a pane of the tab rather than an overlay over it, so neither `Modal`/`useOverlay` nor a back registration is involved. §3's pin grammar becomes `AdvancedMarker` content built from **our** markup (Google's `PinElement` cannot express the dashed-idea / desaturated-ambient states, so badge and teardrop share the `--cat-*` tokens by construction), §6's single amber next-stop ring **moves onto the pin** as this ADR's session-104 amendment promised, and §3's "hollow dashed ring" coordless pin is retired as unbuildable and unneeded — a place with no coordinates has no position to pin.

ADR-0106 said "the list becomes its companion" in Phase 6 but left the shape open. The vision (mockup panel): the **list stays; the map is pulled _into_ it** (ADR-0106 Decision 3, "the list is built to accommodate the map"):

- **Phase 3 (today):** list only.
- **Phase 6 default:** a **map pane on top + the list as a draggable bottom sheet** (the standard maps+list pattern — Google Maps / Wanderlog / Airbnb), with a **`רשימה / מפה` segmented toggle** to take either full-screen. Full-screen map keeps a **peeking list sheet**.
- It's the **same pins, same filters, same offline derivation** — the map only adds the spatial canvas + the "me" dot + per-day connectors/routes (ADR-0106-D/E). The list is never thrown away, so the Phase-3 investment carries forward intact.

### 11. Event category is an explicit field (like a booking's type) — the icon no longer decides it

Today a manual event's `category` is inferred from the **icon** the user picked (ADR-0038 §4 Tier-B/manual), while a **booking's** category comes from its explicit **type** (icon glyph-only, ADR-0038's 2026-07-19 amendment). That asymmetry is wrong now that **category drives the pin colour** (§3) — the colour should be a deliberate choice, not a side effect of an icon. **Decision:** the EventForm (and the maybe-item add flow) gets an **explicit category selector**; **the icon becomes glyph-only everywhere** and no longer sets `category`. Category still yields a **default icon** (`iconForCategory`, overridable as a pure badge), so quick entry stays fast. This **amends ADR-0038 §4** (recorded there); no schema change — `Event.category`/`MaybeItem.category` already exist, this only changes _how the value is chosen_. Two specifics:

- **Same primitive as the booking type picker — `ChoiceGrid`.** The booking type selector (`BookingSheet`) is already a `ui/primitives/ChoiceGrid`; the event category selector is the **same `ChoiceGrid`**, not a new component (frontend `CLAUDE.md` layering / rule 8), so "what kind of thing is this" reads and behaves identically for a booking or an event. Because there are **9** canonical `EventCategory` values (vs. the booking picker's 6), the cards are **compact and laid out in a horizontally-scrollable row** (edge-fade mask, like the filter chips) rather than a fixed 3-up grid that would be too tall. **No per-card colour swatch:** 5 of the 9 categories fold to the single `leisure` hue, so repeated swatches misread as duplicate/overlapping colours — the category→colour mapping lives on the resulting pin and the pin legend, not on the selector (the booking picker has no swatch either).
- **A booking-seeded event derives its category from the booking — the selector is not shown.** An event created from a booking seed (flight/hotel/train/…) has **no manual category selector**; its `category` is `categoryForBookingType(type)`, **read-only**, surfaced as the same "✨ נגזר מסוג ההזמנה · `<category>`" readout the booking form already uses (ADR-0038's 2026-07-19 amendment — the type owns the category). The explicit selector is for **manual, non-booking events** only.

### 12. The Places picker flow (Phase-1 keystone)

The picker gates the whole epic (ADR-0106 Phase 1), so its interaction is designed here (mockup panel), not just referenced:

- **Search → predictions → select.** Typing drives **Google Autocomplete**; each prediction shows the primary name + secondary address. Selecting one runs **create-or-link**: it creates a `Place` (or links an existing one) enriched with **coordinates · address · IANA timezone (ADR-0107) · rating (§9)**, and caches all of it **on the row** (ADR-0048 "the row is the cache" — pick once, re-read free and offline).
- **Dedup by `googlePlaceId` is visible.** A prediction whose `googlePlaceId` is already in the trip shows a **"כבר בטיול"** chip and **links to the existing `Place`** instead of creating a duplicate — the dedup ADR-0051 said "arrives with the picker," surfaced in the UI so the user understands why no second copy appears.
- **Cost is honest in the UI.** A footer states the **session-token** model (billed per _search_, not per keystroke) — the one paid operation (ADR-0106 Decision 5); the list, filters, and cached re-reads cost nothing.
- **Name-only "Place-lite" fallback** (offline / no acceptable match): save by name, listed immediately, **auto-enriched** the next time it's picked in the picker (no coords/timezone/rating until then — ADR-0106 verification point 5).
- **One shared search core, two presentations.** The same core backs the **in-form picker** (single-select) and the **Phase-5 Map research** surface (multi-result browse → "＋ אולי"); only the shell differs — the "shared core" lean is ADR-0106's open FE-arch call, and the design assumes it.

## Reuse audit (frontend `CLAUDE.md` / ADR-0096)

The mockup is standalone HTML and deliberately hand-rolls everything — it is a _look/behaviour_ reference, **not** a component-structure one. The build must reach for the existing layers first (frontend `CLAUDE.md`; root rule 8). Verified against the current tree:

- **Filter chips → `ui/primitives/ChoiceGrid` (`pills`), extended not forked.** `IndexBookingsView` already renders its category chips through `ChoiceGrid` + `lib/index-bookings.ts`; the Map filter row is the same primitive (ADR-0098's audit already extracted the `pills` layout for exactly this).
- **Category selector → the _same_ `ChoiceGrid`** the `BookingSheet` type selector uses (§11) — not a second card component.
- **Day strip → `ui/domain/DayStrip`** (§1), reused as-is; the only new bit is making `setActiveDate` context-aware in `state/nav-state.tsx`/`resolveBack` (a rule addition, not a new mechanism — frontend `CLAUDE.md` "Navigation & back").
- **Empty / no-match / offline / loading → `ui/feedback/`**, never bespoke divs: `EmptyState` (no places, no filter match), `StatusBanner` (the offline "last saved locations" and the "location off" strips — `IndexBookingsView` already uses both), `LoadingState`/`Skeleton` (list load). The mockup's `.empty`/`.banner` are mockup-only.
- **The place row → `ui/domain/ListRow`** (leading badge + title + meta + one trailing action) — the generic managed-list row already shared by bookings/documents/members; extend it, don't grow a bespoke `.place` (frontend `CLAUDE.md` "a row that shows an X").
- **Zone chip → an addition to `ui/primitives/WhenField`/`TimeField`** (ADR-0107), not a new time control.
- **`PlacePicker` is net-new** (`ui/primitives`), one component wired into every place slot (event/booking/transport-from-to/maybe); the "one shared search core vs. two presentations" call is ADR-0106's open FE-arch question (leaning shared). Any overlay it opens (the picker sheet, the zone picker, the geolocation pre-prompt if modeled as a sheet) goes through **`Modal`/`useOverlay`** — never a hand-rolled `createPortal` overlay (lint-blocked, ADR-0090).
- **Per-enum lookups are `Record<EventCategory, …>` `as const`** (like `constants.ts`'s `BOOKING_TYPE_ICON`), not switches/ternaries: the category→pin-colour palette and the category→default-glyph both. Enum values import from `@waypoint/shared` (`EventCategory`, `categoryForBookingType`, `iconForCategory`); the new `Place.rating`/`userRatingsTotal` shapes live in `@waypoint/shared`, mirrored to `schema.prisma` (non-negotiable rule 3). All copy → `i18n/he.ts`, tunables → `constants.ts`.
- **`IconPicker` stops writing `category`** (glyph-only in every host — §11 / ADR-0038 amendment): it already passes `undefined` in Trip mode (`onChange(glyph, tripMode ? undefined : categoryForIcon(glyph))`); the change is to make that unconditional and let the `ChoiceGrid` (manual) or `Booking.type` (seeded) own the category. `categoryForIcon` is retired as a category source.

## Scope of this design session, and what is deliberately deferred

This session (ADR-0106 roadmap #1) designed the Map **surface** in depth and is considered **complete**: the list-first Phase-3 tab, the day-strip reconciliation, the filter chips, the mode defaults, the **category-coloured pin/marker** (list badge + map teardrop), the **geolocation/near-me** UX, **places + timezones in the forms** (one place / two places, explicit category), **ratings**, the **Phase-1 Places-picker flow** (§12), the **Phase-6 map look + the map↔list integration vision** (§10), and a **reuse audit**.

**Deferred, by explicit decision (2026-07-23): the _detailed_ design of Phase 5 (research results) and the _fully-rendered_ Phase 6 map — to their own build sessions, not now.** Rationale:

- Both are the **last phases** and ship after 1–4; nothing renders until the picker (P1) works, which is gated on the human Google Cloud setup + the BE-arch key/cost model.
- **Phase 6 is pricing/API-sensitive:** ADR-0106 itself says the design/FE-arch/BE-arch sessions must "confirm current API details" (Google changed Maps pricing in 2025). Its **direction is already fixed** (ADR-0106 §A–F: JS API, brand `mapId` styling, `AdvancedMarkerElement` pins, connector→route spectrum, per-day macro, routes-are-visibility) and its **look + list integration are captured here** (§3 pins, §10 integration). Pixel-detailing the rendered map before that confirmation would likely go stale.
- **Phase 5 reuses the picker's shared search core** (§12) and the existing result-card grammar (`plan-mode-v1.html` "Place research", design-language "Plan-mode components"), so it is low-risk and best mocked **against the real picker** when built.

> **Phase 5's design landed 2026-07-25 in [ADR-0115](0115-plan-mode-place-research.md)** (`mockups/map-research-v1.html`), which refines **§2** of this ADR: the Plan-mode search icon does not _replace_ the free filter with Google research — the overlay opens free in both modes and Plan mode **adds** the paid half behind an explicit `חיפוש בגוגל`, because Phase 5 is the first surface that spends money per keystroke. Mocking against the real picker (as instructed above) also killed three fields `plan-mode-v1.html` drew that the shipped pipe cannot supply: the ★ (Enterprise-tier, deferred by [ADR-0111](0111-places-field-mask-tier-and-rating-deferral.md)), a distance (a prediction carries no coordinates), and a category glyph (`types` aren't in the field mask).
>
> **Phase 6's design landed 2026-07-26 in [ADR-0121](0121-embedded-map-phase-6-design.md)** (`mockups/map-embedded-v1.html`), the last of the deferrals above. It followed this section's instruction literally — reconfirm current Maps API + pricing **first**, then design — and the reconfirmation is recorded in its §1: ADR-0106 §A–F and ADR-0108 §1 held, two details moved (a `mapId` is now mandatory rather than merely enabling, and the cheap Routes tier caps at 10 intermediate waypoints). §10 above carries the resulting shell; **paid Routes / live ETAs remain sequenced after**, the one piece of ADR-0106 §D still unbuilt.

So a future chat should treat the P5-results and full-P6-map mockups as **not-yet-done and intentionally so** — pick them up in (or just before) their implementation phase, re-confirming current Maps/Places API + pricing first. Everything needed to _start_ is in ADR-0106 (direction/phasing), this ADR (surface/pins/integration), and ADR-0107 (time). `navigate-to-next` (ADR-0106 D6 / ADR-0045) is likewise left to its Phase-4 build.

## Consequences

- **Design-language is updated in this change** (CLAUDE.md founding principle): the "Map" entry and the decorative-palette sentence describe **category-coloured pins** (5-hue palette, ADR-0038/0028) — list = rounded category badge, map = category teardrop — restoring, not dropping, "map pin categories" in the decorative palette. The `trip-dashboard-v2.html` map sketch's pin colours are kept; its teardrop-in-a-list is superseded by the rounded badge. The mockup catalog gains this file's entry.
- **The three ADR-0106 open design questions are closed:** geolocation UX (§6–7), multi-facet union + colour-by-most-committed (§4), and the Index-grammar reuse (§2). The multi-day-place question is closed in §5. ADR-0106's "Open questions" are annotated to point here; **ADR-0106 Decision C** (teal-on-pins) and **ADR-0038 §4** (icon-drives-event-category) are annotated as revised by this ADR.
- **Mostly presentation, with two small model touches for the FE/BE-arch + data sessions to absorb:** the pin/list/filter/near-me layer is pure view state (posture of ADR-0098/0100); the two additions are **`Place.rating`/`userRatingsTotal`** cached at pick time (§9, one field on the existing Details call) and **surfacing `Event`/`MaybeItem` category as an explicit form field** (§11, no schema change). The place-usage derivation, the shared-search-core call, and ADR-0107's zone threading remain the FE-arch session's to structure.
- **Cost discipline is preserved** (ADR-0106 Decision 5): list + filter + near-me-sort is pure derivation; ratings ride the pick-time Details call already being made; the only paid Google operations remain new searches (Phase 5) and rendered tiles (Phase 6).
- **The pin scales straight into Phase 6:** the category-coloured badge (list) and category-coloured teardrop (map) are one colour system, so the list and the rendered `AdvancedMarkerElement` map (ADR-0106 Decision B) never diverge; the map only adds the spatial canvas, the "me" dot, and the amber route ETA / next-stop ring.

## Alternatives considered

- **Teal Waypoint pin + category-as-glyph + amber commitment core** (this ADR's own first draft, and ADR-0106 Decision C's "teal on the pins"). Rejected on review: it contradicted the earlier, still-standing agreement that pin colour is **category**-driven (ADR-0038 §2 + ADR-0028's decorative palette, which sanctions category pin colours "never amber or teal"), and putting teal on every pin dilutes teal-as-signal. Category colour is the loud figure; teal/amber keep their affordance/time roles off the fill. The Waypoint marker stays the brand + shape heritage, not the pin's colour.
- **Let the icon keep deciding an event's category** (status quo, ADR-0038 §4). Rejected (§11): now that colour = category, the category must be an explicit, deliberate field like a booking's type — not a side effect of icon choice.
- **A teardrop map-pin as the list-row badge** (one shape everywhere). Rejected: a tilted teardrop reads as a misplaced map pin in a list and its tip points sideways; a rounded category badge is the right list idiom, the teardrop is the map idiom (both share the category colour).
- **Ask for geolocation on tab open** (so distances are ready immediately). Rejected here, and **narrowed by the session-134 amendment**: the objection was to a _cold permission prompt with no stated reason_ — the classic dark pattern — not to the timing. The tab now offers on open, but only ever as our own reason-first card (or, with standing permission, as no prompt at all); ADR-0006's own-device posture is intact and reads still never depend on it.
- **Surface a multi-day place on edge days only** (drop it from middle days entirely). Rejected: you always want to be able to find your hotel on the map mid-stay; the ambient treatment shows it as context without pretending it's a day-anchored commitment — matching how the day view already handles the same span (ADR-0054/0064).
- **Surface a multi-day place identically on every span day** (a loud pin every day). Rejected: it mis-reads the day filter (a mid-stay hotel is not a thing anchored to _that_ day) and re-introduces exactly the "counted like a block" error ADR-0054 fixed for the glance.
- **A spatial "me" dot mini-map for near-me in Phase 4** (bring a slice of Phase 6 forward). Rejected: it would pull the most expensive, least-offline-friendly piece (rendered tiles) into the phase specifically scoped to avoid it; the list re-sort + distance chips answer "what's near me" completely without a render, and the sort survives unchanged into Phase 6.
- **A second, map-specific filter component.** Rejected outright (CLAUDE.md rule 8): the Index already ships the chip/search/mode-accent primitive; a parallel copy is the exact trap ADRs 0078/0079/0094/0095 exist to undo.
- **A bespoke map day strip with an "all days" pill** (this ADR's own first draft). Rejected once checked against the shipped `DayStrip`: it duplicated a shared component, mis-drew it (it's header chrome with weekday-over-number cells, not a white pill row), and couldn't hold "all days" honestly (the app has one active date). The reconciliation in §1 — reuse the real strip, focus-in-place on the map, "all" as a map-local chip — is both less code and more consistent.
- **Keep the strip navigating to the Day view from the Map too** (leave its behaviour byte-identical everywhere). Rejected as bad UX where it matters: tapping "day 3" while exploring the map to have it yank you into a schedule list defeats the map. And it isn't even the strip's real rule — the Day view already updates _in place_; the Map just extends that.
- **A separate map-local full day-picker** (leave the header strip untouched, add a second day selector on the map). Rejected: two day-number rows on one screen is redundant and cluttered, and it ignores that the map is genuinely a day-scoped surface the shared strip should drive.
