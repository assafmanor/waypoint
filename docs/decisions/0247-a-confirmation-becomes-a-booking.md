# 0247 — A confirmation becomes a booking

**Status:** Proposed (2027-01-02). The owner agreed to pay for AI for this one job, on a foundation that later AI features can use. The provider, the screens and building it wait for the trial in `backend/trials/booking-import/`.
**Mockup:** [`a-confirmation-becomes-a-booking-v1`](../../mockups/a-confirmation-becomes-a-booking-v1.html)
**Relates:** [0004](0004-integrations-are-pipes.md) (pipes, not screens), [0108](0108-maps-and-places-backend-architecture-key-model-and-cost.md) (paid lookups have a daily cap), [0134](0134-the-map-is-where-a-forms-place-comes-from.md) (the form opens from a draft), [0245](0245-people-bring-their-own-assistant.md) (assistants)

## Context

Someone with an assistant can hand it a confirmation and have it add the booking (ADR-0245). The owner expects many people to do that, but not all. Everyone else types dates, times and codes by hand.

ADR-0245 refused a chat inside Travelive because "we would pay for the model". **This reopens that for one narrow job**: a single read of a single document, capped per person. The owner said yes to that on 2027-01-02, and asked that more could be built on it later. A chat is still out.

## Decision

1. **One door, inside the booking form.** A row above the type grid on the form's first step. Five screens open that form, so all of them get it and none gains a button. Hidden on a finished trip and on an edit.
2. **The person gives one confirmation**: a file, a photo or copied text. Reading starts at once. The line saying that an outside AI service reads it, and how long it may keep it, stands before the choice. The number of days follows the provider.
3. **Nothing is saved until the person has seen it.** Every booking found is a `ListRow` with its confirmation code, which the bookings screen leaves out ([0179](0179-a-booking-row-says-what-then-when-and-the-code-is-a-read.md)) and this list needs, because it is being checked. A tap opens the ordinary form, filled. What the document did not say is named as missing, never guessed. A booking already in the trip is shown apart and not added. Attaching the document to the booking is on by default and can be turned off there, because the whole group can open it.
4. **When it cannot**: offline, the row is off and says why. A document that is not a booking offers another try or the empty form. A used-up daily limit turns the row off the same way, and a service that is down says that nothing was added. A booking the form would refuse, such as one dated outside the trip, says why on its row and holds back the adding until it is corrected or removed.

### How it works

- **`POST /trips/:tripId/booking-imports`** takes the file or text and answers with proposed bookings. It stores nothing: no copy of the file and none of its text, in the database or the logs. Only the use is recorded (below). The client then saves through the writes it already has, in one change group, with the document attached through the outbox.
- **One model call with a fixed output schema and no tools.** So text inside a document that gives orders has nothing to order. The server validates the answer and the person checks it. The rules for what to take are the ones in the `add-booking-from-email` skill. They move to one shared place, so the two ways of importing cannot drift.
- **Places and times reuse the assistant's code** (`PlaceFinderService`, and the booking half of `ChangePlannerService`), moved out of `assistant/`. The planner refuses a journey without both ends, where an import must return it with the end missing. Several matching places also count as missing: a wrong pin is worse than none.
- The providers differ on HEIC, so none is sent any. The browser converts one to JPEG, as it does an avatar; a browser that cannot open HEIC refuses the file and says so.

### The foundation: `backend/src/ai/`

Every AI feature goes through one door, `AiService.run(job, input)`. Nothing else in the backend may call a provider.

- **A job is a row in a registry**: its instructions, its zod answer schema, its provider and model, its longest answer, and its limit per person per day. Import is the first. The next feature adds a row and its own screen.
- **A provider is one small adapter with one method**, over plain HTTP. It translates a request and nothing more, so changing provider, or giving two jobs different ones, is a change to a row. `backend/trials/booking-import/ai.ts` is written to move here.
- **The answer is always checked against the job's schema**, and a job has no tools. What a document says can then reach the person's review list, and nowhere else.
- **Use is recorded in one table**: person, job, model, tokens, cost, outcome and time, never content. The daily limit per person and a monthly spending limit over all jobs are both counted from it. The throttler store the place lookups use would not do: it is in memory, so every deploy would reset the limits.
- **Off by default.** An environment variable lists the jobs that are on, as `ASSISTANT_ACCESS` does for assistants. A job that is off, or has no key, hides its row.

Left out until a feature needs it: streaming, conversations, tools, falling back to a second provider, and a queue. Each would be a guess today, and none changes what is above.

### Order of work

1. Measure which model reads confirmations correctly, and at what price, on 22 invented ones (the repo is public). **Run on Gemini 3.1 Flash-Lite, 2027-01-02: 21 of 22 fully right, 239 of 240 facts, 0.07 cents each at its paid price.** It read `R0OB18` in a photo as `R00B18`. It ignored the text that gave orders and copied no passport or card number. One run, and invented confirmations are tidier than real ones. Claude and GPT have not been run.
2. The foundation and the endpoint, with tests that include documents written to mislead it.
3. The screens. **The feature is usable here.**
4. Only if it is used: sharing straight from another app on Android, then an address to forward emails to. An iPhone offers no way to share into a web app.

## Consequences

- Travelive pays per document. Measured at 0.07 cents each on Gemini 3.1 Flash-Lite (step 1). Real confirmations are longer, so expect more.
- A confirmation leaves our servers for the provider. Anthropic and OpenAI may keep it for up to 30 days, Google for 55, and none of them trains on paid use by default (read 2027-01-02). Documents otherwise never reach an AI (ADR-0245), so the screen says so every time.
- Forwarding by email will need what this leaves out: a mail provider, somewhere to keep an unanswered import, and a notification.
- An email that _changes_ a saved booking is shown as already in the trip. Updating it stays a manual edit in this version.

## Alternatives considered

- **Reading people's inboxes (Gmail).** Replaces the v1.1 plan in the feature catalog. It asks for every email to reach a few, needs Google's security review, and covers only Gmail.
- **Parsers per airline and hotel site.** No cost per document, but each one breaks whenever its sender changes the layout.
- **Saving through the approvals page (ADR-0245).** It can only approve or decline, and this needs correcting.
- **Leaving it to assistants.** Free, and the right answer if nearly everyone connects one.
- **Asking the import's provider directly, with no `ai/` module.** Less to build, but the second feature would copy the key handling, the limits and the cost record, or go without them.
