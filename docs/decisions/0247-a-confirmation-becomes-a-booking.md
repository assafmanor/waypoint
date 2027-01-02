# 0247 — A confirmation becomes a booking

**Status:** Proposed (2027-01-02). Nothing built.
**Mockup:** [`a-confirmation-becomes-a-booking-v1`](../../mockups/a-confirmation-becomes-a-booking-v1.html)
**Relates:** [0004](0004-integrations-are-pipes.md) (pipes, not screens), [0108](0108-maps-and-places-backend-architecture-key-model-and-cost.md) (paid lookups have a daily cap), [0134](0134-the-map-is-where-a-forms-place-comes-from.md) (the form opens from a draft), [0245](0245-people-bring-their-own-assistant.md) (assistants)

## Context

Someone with an assistant can hand it a confirmation and have it add the booking (ADR-0245). The owner expects many people to do that, but not all. Everyone else types dates, times and codes by hand.

ADR-0245 refused a chat inside Travelive because "we would pay for the model". **This reopens that for one narrow job**: a single read of a single document, capped per person. It needs the owner's yes.

## Decision

1. **One door, inside the booking form.** A row above the type grid on the form's first step. Five screens open that form, so all of them get it and none gains a button. Hidden on a finished trip and on an edit.
2. **The person gives one confirmation**: a file, a photo or copied text. Reading starts at once. The line saying that Claude reads it stands before the choice.
3. **Nothing is saved until the person has seen it.** Every booking found is a `ListRow` with its confirmation code, which the bookings screen leaves out ([0179](0179-a-booking-row-says-what-then-when-and-the-code-is-a-read.md)) and this list needs, because it is being checked. A tap opens the ordinary form, filled. What the document did not say is named as missing, never guessed. A booking already in the trip is shown apart and not added. Attaching the document to the booking is on by default and can be turned off there, because the whole group can open it.
4. **When it cannot**: offline, the row is off and says why. A document that is not a booking offers another try or the empty form.

### How it works

- **`POST /trips/:tripId/booking-imports`** takes the file or text and answers with proposed bookings. It stores nothing: no table, no copy of the file, nothing in the logs but the outcome and the cost. The client then saves through the writes it already has, in one change group, with the document attached through the outbox.
- **One model call with a fixed output schema and no tools.** So text inside a document that gives orders has nothing to order. The server validates the answer and the person checks it. The rules for what to take are the ones in the `add-booking-from-email` skill. They move to one shared place, so the two ways of importing cannot drift.
- **Places and times reuse the assistant's code** (`PlaceFinderService`, and the booking half of `ChangePlannerService`), moved out of `assistant/`. The planner refuses a journey without both ends, where an import must return it with the end missing. Several matching places also count as missing: a wrong pin is worse than none.
- **A cap per person per day**, on the throttler store the place lookups use, and a monthly spending limit on the API account. Without an API key the row does not appear.
- The model does not accept HEIC. The browser converts one to JPEG, as it does an avatar; a browser that cannot open HEIC refuses the file and says so.

### Order of work

1. Collect real confirmations, with names and codes changed, and measure which model reads them correctly and at what price.
2. The endpoint, with tests that include documents written to mislead it.
3. The screens. **The feature is usable here.**
4. Only if it is used: sharing straight from another app on Android, then an address to forward emails to. An iPhone offers no way to share into a web app.

## Consequences

- Travelive pays per document. Estimated at under $0.10 each with the strongest model, not measured. Step 1 measures it.
- A confirmation leaves our servers for Anthropic, which may keep it for up to 30 days. Documents otherwise never reach an AI (ADR-0245), so the screen says so every time.
- Forwarding by email will need what this leaves out: a mail provider, somewhere to keep an unanswered import, and a notification.
- An email that _changes_ a saved booking is shown as already in the trip. Updating it stays a manual edit in this version.

## Alternatives considered

- **Reading people's inboxes (Gmail).** Replaces the v1.1 plan in the feature catalog. It asks for every email to reach a few, needs Google's security review, and covers only Gmail.
- **Parsers per airline and hotel site.** No cost per document, but each one breaks whenever its sender changes the layout.
- **Saving through the approvals page (ADR-0245).** It can only approve or decline, and this needs correcting.
- **Leaving it to assistants.** Free, and the right answer if nearly everyone connects one.
