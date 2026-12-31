# 0245 — People bring their own AI assistant

**Status:** Accepted (2026-12-31); "Copy trip for AI" built; foundation built, switched off, and the assistant address refuses everyone
**Relates:** [0004](0004-integrations-are-pipes.md) (integrations are pipes), [0011](0011-hard-soft-event-model.md) (hard/soft), [0012](0012-conflict-lww-undo.md) (undo), [0013](0013-google-only-auth-v1.md) and [0020](0020-auth-session-architecture.md) (sign-in, tokens), [0081](0081-group-change-feed.md) (the change feed)

## Context

The owner wants people to ask about and edit their trips from the AI assistant they already use, inside that assistant's own app, with any assistant rather than a chosen few. Assistants that accept outside tools have converged on remote MCP over HTTPS, mostly with OAuth sign-in. They differ in who may add a server by address, and some let people switch off the "allow this?" prompt, so the backend cannot rely on that prompt.

## Decision

Travelive serves one remote MCP endpoint from the existing backend, in front of the existing services. It has no per-assistant code and runs no model of its own.

- **Connecting is one pasted address.** Then Google sign-in and a permission page: read my trips, add and edit plans, request booking changes, optionally limited to chosen trips. Travelive becomes a small OAuth authorization server, with Google still proving identity. Assistant tokens and app tokens never work in each other's place. Settings lists connections and revokes them.
- **Soft plans apply at once. Hard events, bookings (including new ones) and every deletion wait for approval.** The server holds the pending change and writes the old and new values from its own data. An assistant saying "the user agreed" never counts.
- **Approval happens inside the assistant where it supports MCP elicitation, otherwise on a Travelive page opened from a link** (owner's call). The link works only for the signed-in person who asked, for 24 hours. Either way, approval is refused if the booking changed meanwhile.
- **Reads name their fields.** Confirmation codes and WiFi are hidden unless the person turns them on for the connection and a trip admin allows it for the trip. Documents, emails, invite links and share links are never sent. Free text passes through `redactForAssistant` (`packages/shared/src/assistant-redaction.ts`), not the sharing filter, which deletes ISO dates and every link and misses codes without a separator. Pass it the trip's own codes and WiFi passwords, so one repeated in a title goes whatever its shape.
- **A trip admin can turn assistants off for a trip**, because connecting shares the whole group's plan with one member's AI provider.
- **The group sees it.** Changes are labelled as made by the person through their assistant, on the item and in a recent-changes list, and one request is undone as a whole on the server.
- **Limits are per person, not per IP**, because hosted assistants share addresses. Assistants get no tool to send messages, fetch URLs, invite people, create share links or delete a trip, and places they add trigger no paid Google lookup.
- **"Copy trip for AI"** copies the plan as text, without codes, passwords or documents, for people who have not connected an assistant. It is built on the device so it works offline. It carries days, unscheduled bookings and ideas; notes and tasks stay out, since free text is where an unrecognisable code hides and the sheet promises there are none.
- **One door per trip, in the trip's header** ([mockup](../../mockups/a-trip-opens-to-an-assistant-v1.html)). A gradient mark beside Share opens one sheet that holds every way to bring an assistant to the trip. Copying is there now; connecting takes the section above it, and the primary button, when it is built. The mark is a sparkle with an arrow leaving it, and the sheet opens by saying the conversation happens in the person's own assistant: the owner worried that a bare sparkle promises an assistant inside the app. For the same reason the sheet has no chat bubbles or sample questions that look tappable. Trip Settings was built first and the owner refused it as too hidden. Share stays apart because it sends a trip to other people, and an integration gets no tab (ADR-0004). The gradient has no violet stop: violet is Plan mode's.

Build order: connect, read-only questions and the copy button; then soft plans with undo and labels; then new trips and booking changes.

### The screens (2026-12-31)

Drawn in [`an-assistant-is-seen-and-switched-off-v1.html`](../../mockups/an-assistant-is-seen-and-switched-off-v1.html), and redrawn the same day in [`assistant-updates-get-a-page-v1.html`](../../mockups/assistant-updates-get-a-page-v1.html) for where connections and changes live. What the drawings settled:

- **Connections** have their own page, `/settings/assistants`, opened by one row in `UserSettings` and a small link in the trip's AI sheet. The full list is not in the sheet, because connections belong to the account and not to a trip. Each is the device list's row (`.set-dev-row`). An assistant's name is whatever it registered, so its web domain always shows beside it. Permissions are not editable there: disconnect and reconnect.
- **The admin's switches** sit in `TripSettings`; codes and WiFi depend on the first switch. Members who are not admins see both values read-only.
- **The label** describes the **last** change, so an edit by hand removes it. A symbol on the row and the sentence in the open card, because rows carry glyphs only ([0174](0174-an-attachment-is-marked-and-opened-and-an-event-has-a-read.md) §8). The first drawing had the words on the row; both are drawn, and the owner has been asked.
- **Changes and approvals get a page, not a place on Home.** The owner found the list on Home crowded and asked about a notifications page behind a button; this is the drawing of it, and the owner has not confirmed its details. One page for all trips: requests waiting for you on top, then a week of assistant changes, one row per request, yours included, served and not buffered in memory. "Check" opens the approval page, never approves in the list, because approval needs the old value beside the new. Undo is not offered once someone edited since. **Undoing a booking change goes through the hard-edit confirm**, because it is one.
- **It is not a second inbox for pushes.** [0198](0198-we-notify-what-you-can-still-miss.md) refuses one because every push already has a home on a screen. This page holds only what has none, so reminders and flights stay out.
- **The button is in the header only while there is something**: a number for requests waiting on you, a dot for changes you have not seen, in neutral ink. When it is absent, the AI sheet's link still reaches the page.
- **The header has to be laid out again to hold it (open, the owner is choosing).** The first drawing hid the other faces while the button showed; the owner asked for a layout with room for everything. Measured with five people and another trip to switch to, a 16-letter name was already cut before the button existed. Three layouts keep it whole: Share moves into the people sheet (recommended: its first question is who joins, and nothing else changes), the button sits in the day row (one day fewer in view), or a third row (52px off every trip screen).
- **An approval link opened by the wrong person and one that never existed show the same page**, naming no trip and no person ([0143](0143-the-invite-pass-arrives-and-gets-stamped.md) §5's rule).

### How the server holds an assistant to this

- **`ASSISTANT_ACCESS`** (`off`, `read`, `plans`, `bookings`) caps every connection in a deployment. Missing is `off`.
- **An assistant's identity travels with the request** (`runAsAssistant`), so existing services keep their signatures and every change they write names the request that caused it.
- **The booking lock is in `ChangeService`** (`sync/assistant-lock.ts`), under the trip's lock. It compares the protected rows before and after a write instead of trusting the operation the caller declared, so the unguarded paths below are covered. Protected: bookings, hard events, events linked to a booking, anything attached to a booking, and the places those stand on. Any deletion is refused too. Of the trip itself, an admin's assistant may change the name and dates and never anything else, approval or not. Trip deletion bypasses `ChangeService` and refuses assistants itself.
- **An approval names its items and the version of each.** Only those items pass, and none if one changed since the person was asked. A booking's linked event is a separate item.
- **Undo is the one deletion that needs no approval**, and only of something the undone request itself created.

## Consequences

- **Elicitation trusts the assistant** to show the question and return the person's real answer. The owner accepted this for convenience; the change is still visible and undoable. Support varies, so test each assistant before building booking changes.
- **Today's hard-event guard cannot be reused as it is.** `confirm` is a boolean the caller sends, `BookingsService.update` writes the linked hard event without it, and `setStatus` is unguarded. The `HARD_EVENT_REQUIRES_CONFIRM` error and the trip snapshot both carry confirmation codes, so neither may reach an assistant.
- **Server-side undo is new work.** Undo lives on the client, status changes log no `before`, and the change log has no field for the connection.
- Text in a trip can still fool an assistant. It can then add misleading soft plans, which are visible and undoable, or pass on what it read to another service, which Travelive cannot prevent. A code typed into a note in an unusual shape can slip past the filter.
- Upkeep is the real cost: the sign-in server, and two generations of the MCP standard until assistants move to the 2026-07-28 one.
- Assistants or plans that accept only listed connectors will not work.

## Alternatives considered

- **One integration per assistant.** More code, and it limits people to the assistants we pick.
- **Official connector directories.** Each needs a company's review; the owner judged the app too small for it.
- **A chat inside Travelive.** We would pay for the model. Reconsider only if a completely free one hosted by someone else fits.
- **Approving only on a Travelive page.** Travelive could be sure the person saw the change, but it takes people out of their assistant every time. Kept as the fallback.
- **A personal access key to paste.** Several assistants expect OAuth, and a pasted key leaks easily.
- **An outside sign-in provider** instead of our own OAuth server. Still open; compare one before building the connection.
