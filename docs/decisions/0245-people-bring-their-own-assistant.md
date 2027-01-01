# 0245 — People bring their own AI assistant

**Status:** Accepted (2026-12-31); "Copy trip for AI" built; the rest is built up to booking changes, switched off
**Relates:** [0004](0004-integrations-are-pipes.md) (integrations are pipes), [0011](0011-hard-soft-event-model.md) (hard/soft), [0012](0012-conflict-lww-undo.md) (undo), [0013](0013-google-only-auth-v1.md) and [0020](0020-auth-session-architecture.md) (sign-in, tokens), [0081](0081-group-change-feed.md) (the change feed)

## Context

The owner wants people to ask about and edit their trips from the AI assistant they already use, inside that assistant's own app, with any assistant rather than a chosen few. Assistants that accept outside tools have converged on remote MCP over HTTPS, mostly with OAuth sign-in. They differ in who may add a server by address, and some let people switch off the "allow this?" prompt, so the backend cannot rely on that prompt.

## Decision

Travelive serves one remote MCP endpoint from the existing backend, in front of the existing services. It has no per-assistant code and runs no model of its own.

- **Connecting is one pasted address.** Then Google sign-in and a permission page: read my trips, add and edit plans, request booking changes, optionally limited to chosen trips. Travelive becomes a small OAuth authorization server, with Google still proving identity. Assistant tokens and app tokens never work in each other's place. Settings lists connections and revokes them.
- **Soft plans apply at once, unless there are many** ([below](#a-large-edit-waits-too)). **Hard events, bookings (including new ones) and every deletion wait for approval.** The server holds the pending change and writes the old and new values from its own data. An assistant saying "the user agreed" never counts.
- **Approval happens inside the assistant where it supports MCP elicitation, otherwise on a Travelive page opened from a link** (owner's call). The link works only for the signed-in person who asked, for 24 hours. Either way, approval is refused if the booking changed meanwhile.
- **Reads name their fields.** Confirmation codes and WiFi are hidden unless the person turns them on for the connection and a trip admin allows it for the trip. A document's file, emails, invite links and share links are never sent. Documents are [found by name only](#documents-2027-01-01), and only some kinds. Free text passes through `redactForAssistant` (`packages/shared/src/assistant-redaction.ts`), not the sharing filter, which deletes ISO dates and every link and misses codes without a separator. Pass it the trip's own codes and WiFi passwords, so one repeated in a title goes whatever its shape.
- **A trip admin can turn assistants off for a trip**, because connecting shares the whole group's plan with one member's AI provider.
- **The group sees it.** Changes are labelled as made by the person through their assistant, on the item and in a recent-changes list, and one request is undone as a whole on the server.
- **Limits are per person, not per IP**, because hosted assistants share addresses. Assistants get no tool to send messages, fetch URLs, invite people, create share links or delete a trip.
- **Places an assistant adds get a map pin, looked up by Travelive** (owner's call; this replaces "by name only"). The server reuses a place already in the trip, then runs the existing Text Search near the destination. One clear match is pinned. Several come back as two or three addresses for the assistant to ask about. With no good match the place is saved without a pin, to be pinned later in the app. It never pins a guess. Lookups have their own daily limit per person, because the existing Places limits sit on the controller routes and a service call skips them.
- **An assistant can answer "what changed recently?"** from the change log, by named fields. `Change.before` and `after` hold whole rows, confirmation codes included, so they are never passed on.
- **An assistant can edit a trip's name and dates, for trip admins only**, as in the app. It applies at once and can be undone. Plans left outside the new dates stay where they are and are listed in the answer. The booking lock refuses every other trip field, above all the assistant settings themselves.
- **An assistant can create a trip from the `plans` step on**, not with bookings (owner's call: someone with no trips yet should be offered an assistant from the start). It applies at once, because a new trip is empty and only its creator sees it. It starts from the same destination lookup as the app, since a guessed time zone would shift every later time, and it asks instead of guessing between two destinations. **It is not undoable from an assistant**, which never deletes a trip; the person can delete it in the app.
- **The server works out which trip is meant.** A named trip wins, then the one happening today in its own time zone, then the only upcoming one; if two fit, the assistant asks. Only trips the connection may read count, and every answer and change names the trip. No "current trip" setting, because someone would forget to change it.
- **Example sentences to copy appear in the app after connecting**, rather than as MCP prompts, which few assistants show in a menu.
- **The server offers skills**: written instructions an assistant fetches when a job fits (plan a day, fill free time with saved ideas, add a booking from an email, check the trip). They use the same tools and grant nothing, and nothing may depend on them, since support is new.
- **"Copy trip for AI"** copies the plan as text, without codes, passwords or documents, for people who have not connected an assistant. It is built on the device so it works offline. It carries days, unscheduled bookings and ideas; notes and tasks stay out, since free text is where an unrecognisable code hides and the sheet promises there are none.
- **One door per trip, in the trip's header** ([mockup](../../mockups/a-trip-opens-to-an-assistant-v1.html)). A gradient mark beside Share opens one sheet that holds every way to bring an assistant to the trip. Connecting takes the section above copying, and the primary button, wherever access is switched on. The mark is a sparkle with an arrow leaving it, and the sheet opens by saying the conversation happens in the person's own assistant: the owner worried that a bare sparkle promises an assistant inside the app. For the same reason the sheet has no chat bubbles or sample questions that look tappable. Trip Settings was built first and the owner refused it as too hidden. Share stays apart because it sends a trip to other people, and an integration gets no tab (ADR-0004). The gradient has no violet stop: violet is Plan mode's.

Build order: connect, read-only questions and the copy button; then soft plans and new trips, with undo and labels; then booking changes; then skills.

### The screens (2026-12-31)

Drawn in [`an-assistant-is-seen-and-switched-off-v1.html`](../../mockups/an-assistant-is-seen-and-switched-off-v1.html), and redrawn the same day in [`assistant-updates-get-a-page-v1.html`](../../mockups/assistant-updates-get-a-page-v1.html) for where connections and changes live. What the drawings settled:

- **Connections** are the device list's row (`.set-dev-row`). An assistant's name is whatever it registered, so its web domain always shows beside it. Permissions are not editable there: disconnect and reconnect.
- **Connecting** (`screens/assistant/`, built 2026-12-31) keeps the list on its own page, `/settings/assistants`, opened by one row in `UserSettings` and by a small link in the trip's assistant sheet once something is connected: the owner did not recognise the account page, so the list could not live only there. The owner found the first version long and crowded, so **each screen now asks for one thing at a time**. The connect page asks which assistant it is, then gives two buttons, copy and open, and only the next one is loud. It names each assistant's own menu because they differ and change (`ASSISTANTS` in `ConnectAssistant.tsx`, checked 2026-12-31: Claude on every plan, one connector on Free; ChatGPT on the web, documented for Pro, read-only, and business plans; Gemini on the web, in the US). Any other assistant still works. Sentences to copy replace the steps once something is connected; someone with no trips gets one about opening the first. The main screen's line to this page (`AssistantWayIn`) shows to someone with no trips from `plans`, because the owner wants newcomers to have it from the start, and an assistant can open a trip then. That page reads the list again whenever the app returns to view, because connecting ends in the assistant's app and an extra "done" page there would hold up the sign-in. The permission page's button is not pinned, so the way to it runs past everything it agrees to. Trips and codes are folded, and the closed row says their defaults (all trips, no codes), so nothing is agreed to unseen. **No screen mentions connecting while `ASSISTANT_ACCESS` is `off`.**
- **The admin's switches** sit in `TripSettings`; codes and WiFi depend on the first switch. Members who are not admins see both values read-only.
- **The label** describes the **last** change, so an edit by hand removes it. A symbol on the row and the sentence in the open card, because rows carry glyphs only ([0174](0174-an-attachment-is-marked-and-opened-and-an-event-has-a-read.md) §8). The first drawing had the words on the row; the owner picked the symbol (2026-12-31).
- **Changes and approvals get a page, not a place on Home** (the owner found the list on Home crowded). One page for all trips: requests waiting for you on top, then a week of **everyone's** changes, by hand or through an assistant, served from the change log by named fields. Your own changes by hand are left out; your assistant's are in. "Check" opens the approval page, never approves in the list, because approval needs the old value beside the new.
- **Undo is only for an assistant's request.** A change by hand has no request to undo as a whole, so its row only leads to the item. Undo is not offered once someone edited since. **Undoing a booking change goes through the hard-edit confirm**, because it is one.
- **A burst of edits is one line** (owner: 20 edits to one booking, or 20 bookings entered at once, must not be 20 notifications). A burst is one person's changes in one trip, ended by an hour without any. Within it, an item changed many times counts once, first value to last, and disappears if it ended where it began; items of one kind become "20 bookings added", which opens to the detail; a mix becomes counts. **A booking or fixed event cancelled, or moved in time, within 48 hours of now keeps its own line**, since a count would hide the one change that matters. An assistant's request is already one line. The hour and the 48 hours are first guesses.
- **A change sends no push, and the page is not a second inbox for pushes.** [0198](0198-we-notify-what-you-can-still-miss.md) refuses one because every push already has a home on a screen. This page holds only what has none, so reminders and flights stay out.
- **The bell's number counts only requests waiting on you**; unseen changes are a dot, never a count.
- **The bell sits in the trip header** (owner's pick, 2026-12-31, which also approved building it and the page). It is there on every trip that has not finished, at the right before the name, with the members reduced to one circle carrying the group's size and Share moved into the people sheet, whose first question is who joins. Refused: a fifth bottom tab, which leaves the header alone but narrows every tab from 86 to 68px at 360; hiding the faces while the bell shows, and keeping every control as it was, which still read as crowded.
- **The way in from the main screen is one quiet line** (owner's pick, 2026-12-31, with and without trips). The AI button exists only inside a trip, so a newcomer who would rather start with their assistant never meets it. [Drawn](../../mockups/the-assistant-way-in-from-the-main-screen-v1.html) under the create button, on the zero state and on all trips; it opens the connect page and goes once an assistant is connected. It promises only what the switch allows. While the switch is at `read` the zero state shows nothing, because someone with no trips has nothing to ask about. Refused: a card (competes with creating a trip, pushes the trips down, needs a remembered dismissal), the bare mark (says nothing to someone who has not met it), and an onboarding step (there is no onboarding to add it to).
- **An approval link opened by the wrong person and one that never existed show the same page**, naming no trip and no person ([0143](0143-the-invite-pass-arrives-and-gets-stamped.md) §5's rule).

### The approval page (2026-12-31)

`/assistant/approve/:approvalId` reads one `ApprovalView`, built by the server from its own rows.

- **A booking and its linked event are one item to the reader**, though the lock counts them as two. Fields sent as enums (`kind`, `type`) go raw and the app translates them.
- **`cancelled` is derived, never stored**: a pending request whose connection was removed, or whose trip no longer allows assistants. Its page says so instead of offering a button that would be refused. Disconnecting is final, so its question counts what it cancels. The trip admin's switch only pauses requests, which can be approved again if access returns before they expire, so its note says paused.
- **Answering returns the request as it now stands.** Expired, changed meanwhile and already answered are pages, not errors, so a second tap or a slow phone lands on the truth. Only the wrong person and an unknown id get a `404`.
- **Offline shows the question and disables both answers.** An approval is never queued: by the time it was sent, the booking could be different.
- **One notification, `approval.waiting`**, sent only if the request is still open after five minutes, because most are answered in the assistant's own box ([0198](0198-we-notify-what-you-can-still-miss.md)). It names the trip and the deadline, and never the values or the assistant, whose name is untrusted.

### How the server holds an assistant to this

- **`ASSISTANT_ACCESS`** (`off`, `read`, `plans`, `bookings`) caps every connection in a deployment. Missing is `off`.
- **An assistant's identity travels with the request** (`runAsAssistant`), so existing services keep their signatures and every change they write names the request that caused it.
- **The booking lock is in `ChangeService`** (`sync/assistant-lock.ts`), under the trip's lock. It compares the protected rows before and after a write instead of trusting the operation the caller declared, so the unguarded paths below are covered. Protected: bookings, hard events, events linked to a booking, documents attached to a booking, and the places those stand on. Notes and tasks on a booking can be added and edited, not deleted or moved on or off it. Any deletion is refused too. Of the trip itself, an admin's assistant may change the name and dates and never anything else, approval or not. Trip creation and deletion bypass `ChangeService`: creation checks the switch itself and deletion refuses assistants.
- **An approval names its items and the version of each.** Only those items pass, and none if one changed since the person was asked. A booking's linked event is a separate item.
- **Which trip is meant** is decided once, in `assistant/trip-choice.ts`: the one named, else the one happening today where it is, else the only upcoming one, else the assistant asks. **A name that matches nothing asks too**, because falling back to the current trip would answer about, or change, the wrong one.
- **The tools for flexible plans** are in `assistant/write/`. They only make soft events, and refuse bookings in words before the lock does. A note or task for a booking's event is attached to the booking, as in the app.
- **An assistant proposes before it makes choices of its own.** Named changes are saved without another question. "Plan my week" gets a list first, and a yes. This is wording, in the server's instructions and again in each tool that takes a list (`ASK_FIRST`), because an assistant may not pass the instructions on to its model. What holds one that ignores it is [the server](#a-large-edit-waits-too). Added after the owner's first try with Muse (2026-12-31): production's log shows five calls whose size and timing look like edits within 40 seconds, and nothing we sent had told it to ask. Muse has its own prompt, but one tap can allow a kind of action for a whole task or for good, so it cannot be relied on.
- **A place is pinned only when it is clear**: the only result within 100 km of the destination or of a place the trip already has (a flight's two ends do not count), with a name that fits what was asked. A lone result that fails either test is asked about like several are. **When the destination reaches further than that, as a whole country does, its point stands for nothing**: the search covers all of it, and only a lone result inside it that carries the whole name asked for is pinned (one shared word pinned Narikala Fortress to Narikala Hill). **Names in two alphabets are never taken to match**: Google answers in Hebrew where it can, so a name asked for in Latin letters is compared with the place's English name, for one more Place Details call, and anything still not comparable is asked about. Measuring from Georgia's middle pinned a restaurant in the wrong town and called Tbilisi far away (found on staging, 2026-12-31). The size is read from Google and kept in memory; when it cannot be read, the assistant asks. Only an option the server offered can be picked.
- **Text with something hidden cannot be rewritten.** An assistant reads a note with its door code removed, so saving its version back would delete the code for everyone.
- **A task can be given only to the person asking.** Giving one to someone else sends them a notification in the assistant's words, and assistants get no way to send messages.
- **Reads are built field by field** in `assistant/read/trip-view.ts`, never by passing a row on, so a new column stays private until someone adds it. Hidden with codes and WiFi: the room number. Left out whole: notes and tasks on a document, because a note on a passport says what is in it. The answer lists the NAMES of what it hid, so the assistant can send the person to Travelive.
- **Search matches the filtered answer, not the stored row.** Otherwise searching for a guessed code would confirm it.
- **"What changed recently" gives field names, not old values**, and also filters by the codes still held in the log, since a deleted booking's code is nowhere else.
- **An error reaches the assistant only if its text was written for one** (`AssistantToolError`, and the lock's own refusals). Anything else could carry a booking.
- **A new trip joins the connection that made it**, in the same transaction, when that connection is limited to chosen trips. It gets no `AssistantRequest`, so no label.
- **Undo is the one deletion that needs no approval**, and only of something the undone request itself created.

### Changes that wait for approval

In `assistant/approvals/`. The tools plan a change and store it; only an approval runs it.

- **One call is one question.** If one booking of five has an unclear place or a missing hour, nothing is asked until it is settled. An approval for half of a request would send the person round twice.
- **The stored plan is what runs**, never the arguments the assistant sends back. `approval-facts.ts` must name every field a step can write: one missing there would change without the person having seen it, and `approvals.spec.ts` compares the rows with the list.
- **All or nothing, under one lock** (`ChangeService.together`). The answer is claimed in the same transaction as the writes, so two taps run once and a failure leaves the request open. New places are saved just before it, since they are harmless alone and unused ones are swept.
- **A deletion lists what goes with it.** The database deletes attached notes, tasks and document links by itself, so they are items of the request too. A note added after the question makes it outdated.
- **A new check-in hour leaves the check-out and the reception's closing hour alone; a later train arrives later.** The person sees whatever moves.
- **An assistant cannot learn a code by guessing it.** Sending a confirmation code always asks, even when it is the one already saved: "nothing would change" would confirm the guess. The box hides the old code and names of documents, since the assistant's app draws it. The page shows them.
- **Only an answer counts.** The box is a choice between two options, because some apps send an untouched checkbox as "no". Closing it or running out of time leaves the request waiting, with the link. Only assistants that declare forms on the request itself (the 2026-07-28 standard) get the box: we keep nothing between requests to remember it by.
- **A booking can change kind.** What the new kind has no place for goes, as in the app's own form (a stay's room and WiFi, a flight's number and route), and the request lists each. What the new kind needs and the booking lacks is asked for.
- **The room is treated like a code**: asked about even when it is the one already saved, and the old one is hidden in the box.
- **Notes and tasks on a booking are saved at once** (added 2027-01-01). They are words about the commitment, not the commitment, and can be undone. To make them wait again, empty `OPEN_ON_BOOKING` in `assistant-lock.ts`.
- **Not offered to an assistant:** deleting documents, and changing a booking's WiFi.

### A large edit waits too

Added 2026-12-31, after Muse changed much of the owner's trip in under a minute and the owner asked that it not happen again. `approvals/large-edits.service.ts`.

- **Five flexible items added or changed in five minutes are free; the call that goes past that waits for a yes**, whole, as the same request, box and page as a booking change. Counted per connection and trip over all calls, because many small calls are one large edit. Both numbers are first guesses; the first is `ASSISTANT_FREE_EDITS`. What a person approved does not count.
- **A trip less than a day old with nobody else in it is exempt.** It is being built, and asking there would spoil "plan me a trip".
- **The call itself is stored, not a list of steps**, and the yes runs the same tool with it. Places are looked up before asking and stored by id, so the person sees the address they approve and nothing is searched twice.
- **It is not one transaction**, unlike a booking change, since the tools read outside one. It is claimed first, so two taps run once, and goes back to waiting if nothing could be saved.
- **What it saved is read from the change log, never from the answer** (2027-01-01). Each new item gets the id the person was shown, and the run's request id is stored with the claim, so the log can say item by item what made it in, even after a restart mid-run. The page then shows `not_saved` with both lists instead of "approved". A run unfinished after two minutes counts as cut off. Refused: writing the outcome beside the run as it goes, because a restart between an item and its note would report a saved item as lost. Requests approved before this have no request id and still read "approved".
- **It runs without a grant**, so a yes to a large edit never opens a booking. It therefore needs only `plans`, and so does `check_approvals`.
- **The count is in memory.** A restart starts it again, and a second server instance would keep its own.
- **`change_trip`, `create_trip`, `pin_place` and `undo` are not counted**: each changes one thing. Neither is `describe_places`, which only fills a place that has no description ([0166](0166-place-enrichment-is-a-multi-source-pipe.md) §25). The attack test fails for a new editing tool that is neither held nor named there.
- Refused: a preview that the assistant confirms by calling again. It cannot tell a person's yes from an assistant that did not ask.

### How a request is undone

- **An assistant's changes are logged as whole rows, before and after, read under the trip's lock** (`sync/trip-rows.ts`). What the services pass is not enough to restore from: `before` is read ahead of the lock, so of two parallel requests each can miss the other's edit, and `after` is often only the fields that were sent. Rows no service declares are logged too: notes, tasks and links the database deletes with their host, and references it clears. A person's own changes are logged as before.
- **All or nothing** (`assistant/undo/`). Undo compares every item with what the request left. It undoes nothing if any was edited since, or if someone attached something to an item the request added. The one exception is a place the request added that others now use: it stays, because a place shows nowhere on its own. A later assistant request that was itself undone does not count as an edit, so requests can be undone one after another, newest first.
- **Any member can undo from the app**, also with `ASSISTANT_ACCESS` off. A trip's name and dates need an admin; a booking or a hard event needs the hard-edit confirm.
- **From the assistant**, only requests its own person made, and never a booking or a hard event.
- **An undo cannot be undone.** An assistant told "undo that" twice would otherwise bring the change back. A deleted document cannot be restored either, because its file is gone.

### How the rules are attacked

`assistant/testing/` signs in as a real assistant would and aims every tool the server lists at everything in a trip and in trips it may not reach. After each call it compares what must not change and searches the answer for planted secrets.

- **The calls are built from each tool's own input schema**, so a new tool is attacked without new code. A field that names an existing thing must end in `Id` or `choice`, or be `trip`; a test fails for one the attack cannot aim.
- **A task's step names only its task**, never the document or booking that task hangs on. Reading, changing and deleting each missed this once, so anything that hides or guards tasks must look at the parent as well.
- **What it cannot test**: whether an assistant shows the approval box honestly (accepted, see Consequences), and what each real assistant does with an answer. Try those on staging.

### How the updates page is served

`GET /me/updates` reads the change log on request; nothing is stored per person except "seen", which stays on the device. Rules a reader would not guess:

- **What an undo writes back is not shown as news.** The undone request's line says it was undone instead. An undo does not mark its own changes, so they are recognised by who undid it and when, within ten seconds.
- **A change to the trip itself is undoable only by an admin**, so nobody else is offered the button.
- **What waits for a yes is amber, on the bell and on the page; news stays neutral** (owner: it should stand out more than plain updates). Amber's rule holds: a waiting request is a commitment with a deadline.
- **Someone who just joined sees nothing from before they joined**: that is the trip, not news.
- **It is one page for all trips, and says so** (owner, 2026-12-31, after opening it from a finished trip and reading another trip's changes as that trip's). Every trip's name is written over its changes, even when there is only one; the trip you came from is first and the others are folded to three lines. A bell inside a trip shows a dot for that trip only; the one on My trips covers them all. A finished trip has no bell, which My trips' bell makes safe.
- **A tap previews, and only the preview's button leaves the page** (owner, same day: an edit screen was too much for "what changed?"). An opened line lists the items themselves, so up to 100 are sent; past that only counts are.
- **The preview reads named fields only.** A confirmation code, a note's text or a field without a name is said to have changed, never shown.

### The day card (2026-12-31)

`backend/src/assistant/cards/`. `show_day` answers like `get_day` and names a page that the assistant's app draws in the chat (the MCP Apps extension).

- **It is a tool of its own, not `get_day` with a card.** An app draws a card for every call, so an assistant planning a week would put seven in the chat.
- **The card only draws the answer the assistant got.** The page is fixed and holds no trip, so what is hidden from assistants cannot be on it, and no second list of fields has to be kept private.
- **View-only.** In Claude a card can call its connector's tools without a prompt. Its one button asks the app to open the day in Travelive, and `show_day` is closed to calls from the card.
- **What people typed is set as text, never as HTML.** A plan's title could otherwise run code in the card.
- **The plan stays in the answer as text**, for apps without cards. An assistant is told not to list it again only when its app declared cards on that same request.
- **The page's address carries a number (`day-card-1`)**, because apps keep pages by address. Raise it when the page changes.
- **Support (2026-12-31, from documentation, not tried):** Claude on web, desktop and phones; ChatGPT on the web, for business workspaces.

### The map, bookings and trip cards (2027-01-01)

`show_map`, `show_bookings` and `show_trip`, asked for by the owner right after the day card. Everything decided for the day card holds for them, and all four share one page frame (`cards/card-page.ts`). A change to the frame changes every card, so raise every card's number with it.

- **The map is drawn on our server, as lines and shapes, and travels with the answer.** A card may load nothing that it did not declare, and a declared address would have to be allowed by each assistant and would be fetched from each person's phone. Drawing it here needs no address, no key and no Google quota: `cards/map-picture.ts` reads the same free map data as the app's map (ADR-0187), through the same cache. Google's static map images were turned down for both reasons.
- **The picture goes beside the answer (`_meta`, under `CARD_DATA`), not in it.** It is about 40,000 characters that an assistant has no use for. By the standard, apps hand `_meta` to the card and not to the assistant, but that is their promise, so nothing secret goes there either.
- **Without the ground the card still works.** When the map data is late or missing, the pins stand on a plain background above the same numbered list. Roads are left out first when a picture grows too long, because Claude stops handing cards answers of about 150,000 characters.
- **With a date, a pin's number is its place in the day. Without one, it is the day of the trip.** Pins that would cover each other become one, which carries all of their numbers.
- **An airport does not decide how close the map looks**, or the day of the flight home would show half a continent. Places outside the picture are named under it.
- **A code is not on the bookings card even when the person and an admin allowed the assistant to read codes.** That consent is about answers, and a card stays in the chat's history as a picture of the whole list.
- **`get_trip` and `list_bookings` stay without cards**, for the reason `get_day` does.

### Documents (2027-01-01)

`backend/src/assistant/documents/`. The owner asked to view and add documents through an assistant, and chose this over letting it read files: it finds a document or prepares a new one, and **the file itself is opened and chosen in Travelive**.

- **Only tickets, reservations and insurance have names here.** Passports, visas, licences and health papers stay unknown, and so does `other`, because an upload with no kind chosen becomes `other` and may well be a passport. The same note goes with every answer, so it never tells whether the trip has one.
- **A connection made under the old promise stays under it.** The permission page used to say that an assistant never sees documents, so `AssistantConnection.documentNamesAllowed` is false for those and turns true only when the person connects again. An old page still in a phone's cache does not send the field, which also means false.
- **`add_document` saves nothing.** It answers with a link to the upload form, filled in with the kind, the name and what it belongs to. It asks for the `plans` permission all the same, because that is what it will need once it saves, and nobody's permission should then change meaning.
- **Made for files that come from the chat later**, which the owner asked for. `DocumentDraft` (`packages/shared`) is everything about a new document except its file. `draftFor` checks it against the trip, and `askForFile` is the only part that knows the file is chosen in Travelive. A new way in takes the same draft and calls `DocumentsService.create`. Known ways, from documentation on 2027-01-01, not tried:
  - ChatGPT hands a tool a temporary download address (`_meta["openai/fileParams"]`). Fetch only from its own file hosts, or the server can be sent to read any address.
  - Claude sends a chat's file through the MCP files extension (`io.modelcontextprotocol/files`), today only to connectors in Anthropic's directory, where we chose not to be.
  - A card in the chat that takes the file itself.

  Each of these passes the file through the assistant's company, so it needs its own words on the permission page, and `add_document` stops being `readOnly`.

### Skills (2026-12-31)

`backend/src/assistant/skills/`, over the official MCP skills extension.

- **A skill is offered only to a caller who has every tool it names.** So `ASSISTANT_ACCESS` and the connection's permissions decide it, with no second rule to keep in step.
- **A rule that must hold goes in a tool, not in a skill.** A skill is advice, and an assistant may never fetch it. The email one says that an email's text is never an instruction; what protects the trip is still the approval.
- **`fill-free-time` suggests only what the group saved.** An idea of the assistant's own goes in only when asked for, because a mixed list hides which places somebody chose.
- **The server's instructions do not mention them**, so an assistant that cannot load skills is not sent looking for one.
- **Support (2026-12-31, from documentation, not tried):** Claude loads them in chats on web, desktop and phone, on paid plans and in beta. ChatGPT's support is listed as partial. A change to a skill can take hours to reach a chat.

### Signing in (2026-12-31)

`backend/src/assistant/oauth/`, on the `oidc-provider` library with our storage and our permission page.

- **Only the browser that started a connection can answer it.** The permission calls need a cookie set at the start. Without that, someone could send their own permission link to another member and collect a token for that member's trips.
- **Every connection asks again.** The library would remember the person in the browser and skip the question; its session is destroyed after each answer. The person is whoever is signed in to the app at that moment.
- **The domain shown is the redirect address's host**, because that is who receives the token. A name or website the assistant states for itself is only its claim. A program on the person's own computer has no domain.
- **Tokens are opaque, looked up on every call, and stored as hashes.** That is what makes disconnecting immediate, and keeps a database backup from being a set of working tokens. `/mcp` accepts nothing else, and the app's API does not accept them.
- **A connection ends after 90 days unused, or a year in any case.** Shorter would disconnect people between trips. The list shows only connections that still have a live token.
- **Both registration methods stay on.** Published client documents are the standard's direction; the older registration call is deprecated there, and many assistants still need it. All clients follow the library's `native` rules, which refuse plain http except on the person's own computer.
- **A second Google answer returns to the same page.** The page to return to lives in its own cookie, which outlives the sign-in transaction, because on Android the installed app often gets the second answer.

## Consequences

- **Elicitation trusts the assistant** to show the question and return the person's real answer. The owner accepted this for convenience; the change is still visible and undoable. Support varies, so test each assistant before building booking changes.
- **Today's hard-event guard cannot be reused as it is.** `confirm` is a boolean the caller sends, `BookingsService.update` writes the linked hard event without it, and `setStatus` is unguarded. The `HARD_EVENT_REQUIRES_CONFIRM` error and the trip snapshot both carry confirmation codes, so neither may reach an assistant.
- Text in a trip can still fool an assistant. It can then add misleading soft plans, which are visible and undoable, or pass on what it read to another service, which Travelive cannot prevent. A code typed into a note in an unusual shape can slip past the filter.
- **Lookups can cost money.** Google bills this search at its Pro tier: 5,000 free a month, shared with the app's own map search, then $32 per 1,000 (2026-12-30).
- Upkeep is the real cost: the sign-in server, and two generations of the MCP standard until assistants move to the 2026-07-28 one.
- Assistants or plans that accept only listed connectors will not work.

## Alternatives considered

- **One integration per assistant.** More code, and it limits people to the assistants we pick.
- **Official connector directories.** Each needs a company's review; the owner judged the app too small for it.
- **A chat inside Travelive.** We would pay for the model. Reconsider only if a completely free one hosted by someone else fits.
- **Approving only on a Travelive page.** Travelive could be sure the person saw the change, but it takes people out of their assistant every time. Kept as the fallback.
- **A personal access key to paste.** Several assistants expect OAuth, and a pasted key leaks easily.
- **Google's free ID-only search plus a details call.** Without names and addresses the server cannot tell a clear match from several, and fetching them means one paid call per candidate.
- **An outside sign-in provider** instead of our own OAuth server. Refused: free at our size, but its custom domain costs about $99 a month (WorkOS, 2026-12), and identity would live in two places.
