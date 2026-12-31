# Collaboration Model

**Status:** PROPOSED (for review). The requirement: **real collaboration between different users** in v1 — everyone sees the same trip, edits propagate, changes are visible. Built for ~5 members per trip, designed not to preclude more.

## Membership & identity

- **Identity:** each user is a real account (Google sign-in). Not device-local, not a shared login. This is what makes true collaboration and per-user calendar sync possible.
- **A trip has members.** One creator, then others **join via an invite link** (a signed token). Joining adds a membership row.
- **Roles (v1):** two roles, `admin` and `peer` (ADR-0005). The **creator is `admin`**; members who join via invite are `peer`. The distinction is structural from day one. **Trip-settings governance is admin-only and enforced server-side** (ADR-0039): editing trip details, promoting a peer to admin, removing members, and deleting the trip. Admins can promote peers; there is no explicit demotion in v1; when the **last admin leaves, another member is auto-promoted** so a trip is never admin-less. **Everyday editing of soft plans (events) stays open to all members** — the gate is on governance, not the collaborative timeline.
- **Multi-trip (ADR-0021):** a user can be a member of **many trips** (the `Membership` join already allows it — no schema change). The client picks an **active trip** (per-device state); a minimal trip switcher is the app entry point. Overlapping in-progress trips are deferred.

## What is shared vs. personal

| Shared (per trip, all members) | Personal (per member)                         |
| ------------------------------ | --------------------------------------------- |
| Itinerary (events, hard/soft)  | Their Google account connection               |
| Index (bookings, codes)        | Their personal calendar (one-way sync target) |
| Documents                      | Their notification preferences                |
| The "maybe" shelf              | Their device's offline cache                  |
| The change-feed                | —                                             |

## Realtime sync

- Each client subscribes to a channel scoped to its **active trip**.
- When a member commits a change, the server persists it and **fans it out** to other connected members.
- Members see near-real-time updates to the itinerary/index without re-fetching or re-sending messages.
- **Transport:** native **WebSockets** from the NestJS backend, with an in-process per-trip channel manager (fine for ~5 users); Postgres `LISTEN/NOTIFY` if we ever run multiple workers. See tech-stack.md; the model doesn't depend on the exact transport.

## Conflict handling (kept deliberately simple)

At 5 users, heavy conflict machinery (CRDTs, operational transform) is overkill. Proposal for v1:

- **Soft events:** **row-level, server-authoritative last-writer-wins** (ADR-0019), plus **undo**. If two people move the same soft block, the later commit wins and the change-feed shows both actions; anyone can undo their own last action.
- **Hard events:** protected. Editing a hard event requires explicit confirmation (the warning in the mockup) and never happens automatically or via ripple. This drastically shrinks the conflict surface where it matters.
- **The change-feed is the safety net:** "Noam moved ramen to 20:00." Lightweight awareness beats locking. It's _awareness, not a turf war_ — no destructive auto-merge, everything undoable.

**Revisit trigger:** if last-writer-wins produces real pain in practice, upgrade specific entities to a CRDT-backed field. The schema (see data-model.md) records `updated_by` / `updated_at`, which is enough to build that later.

## The change-feed

- Every mutation to shared trip state writes a `change` record: who, what, when, before→after.
- Powers the updates page (`/updates`, opened by the bell in the trip header or on My trips, [ADR-0245](../decisions/0245-people-bring-their-own-assistant.md)) and doubles as an audit/debug log and the basis for undo. The page joins a burst of edits into one line.

## Presence (light, v1)

- Show which members exist and who is connected to Google (avatars + status, already in the mockup).
- **No live GPS location sharing in v1** (privacy + effort). Recorded as out-of-scope (ADR-0006); revisit as an opt-in feature.

## Privacy stance

Private, invite-only. No public trips, no discovery, no social graph. Members' personal data (calendars, notification prefs) is never exposed to other members beyond the light presence above.
