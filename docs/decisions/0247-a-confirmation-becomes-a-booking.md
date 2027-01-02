# 0247 — A confirmation becomes a booking

**Status:** Accepted (2027-01-02). The owner chose Gemini 3.1 Flash-Lite, the screens, and building it on a foundation that later AI features can use. On in production for the owner's account alone since the same day. Opening it to everyone waits for a separate yes.
**Mockup:** [`a-confirmation-becomes-a-booking-v1`](../../mockups/a-confirmation-becomes-a-booking-v1.html)
**Relates:** [0004](0004-integrations-are-pipes.md) (pipes, not screens), [0108](0108-maps-and-places-backend-architecture-key-model-and-cost.md) (paid lookups have a daily cap), [0134](0134-the-map-is-where-a-forms-place-comes-from.md) (the form opens from a draft), [0245](0245-people-bring-their-own-assistant.md) (assistants)

## Context

Someone with an assistant can hand it a confirmation and have it add the booking (ADR-0245). The owner expects many people to do that, but not all. Everyone else types dates, times and codes by hand.

ADR-0245 refused a chat inside Travelive because "we would pay for the model". **This reopens that for one narrow job**: a single read of a single document, capped per person. The owner said yes to that on 2027-01-02, and asked that more could be built on it later. A chat is still out.

## Decision

1. **One door, inside the booking form.** A card above the type grid on the form's first step, with file, camera and paste on it and the line that says who reads the confirmation. There is no choosing screen after it: the owner asked for fewer steps (2027-01-02). Five screens open that form, so all of them get it and none gains a button. Only a new booking has it, never an edit.
2. **The person gives one confirmation**: a file, a photo, or something copied (a picture or text). A file is read at once. What was copied is shown before it is sent, because a clipboard can hold something that was not meant for anyone. The line saying that Google's AI reads it and may keep it for 55 days stands before the choice, and follows the provider. It says AI in words and carries no icon: the sparkle in the trip header already means connecting one's own assistant (owner's call, 2027-01-02).
3. **Nothing is saved until the person has seen it.** Every booking found is a `ListRow` with its confirmation code, which the bookings screen leaves out ([0179](0179-a-booking-row-says-what-then-when-and-the-code-is-a-read.md)) and this list needs, because it is being checked. A tap opens the ordinary form, filled. What the document did not say is named as missing, never guessed. A booking already in the trip is shown apart and not added. The document is always attached to the bookings it was read from, and one line says so and that the whole group can open it. A switch, a list of files and a screen for linking them were built and dropped the same day as too many choices; links are changed later, from the booking.
4. **Several files can be given together**, up to eight, such as a ticket for each traveller (the owner's ask, 2027-01-02). The same flight on three tickets becomes one booking with three documents. Each is saved under the traveller it names, where it names one. A file with no booking in it is named on the list and not saved. Files can also be attached to bookings the trip already has.
5. **When it cannot**: offline, the card says why in place of its buttons. A document that is not a booking offers another try or the empty form. A used-up daily limit does the same, and a service that is down says that nothing was added. A booking the form would refuse, such as one dated outside the trip, says why on its row and holds back the adding until it is corrected or removed. So does a stay or a journey with a day and no hour: its event is saved only with one, so adding it would lose the day without a word. The list asks for that hour under the row, so the form need not be opened.

### How it works

- **`POST /trips/:tripId/booking-imports`** takes the file or text and answers with proposed bookings. It stores nothing: no copy of the file and none of its text, in the database or the logs. Only the use is recorded (below). The client then saves through the writes it already has, in one change group, with the document attached through the outbox.
- **One model call for each file, with a fixed output schema and no tools.** So text inside a document that gives orders has nothing to order. The server validates the answer and the person checks it. The rules for what to take are the ones in the `add-booking-from-email` skill. The ones both need are in `booking-import/reading-rules.ts`, so the two ways of importing cannot drift.
- **Files are read apart and joined by our own code** (`joined` in `booking-import/facts.ts`), not together in one call. That keeps the reading the one the trial measured, says for certain which file holds which booking, and lets one unreadable file fail alone. Two travellers' codes can differ, so a code may join two readings but never keeps them apart, and codes that differ are all kept. Places are looked up after the joining, because each lookup costs more than a reading.
- **Places come from the assistant's `PlaceFinderService`**, imported from `assistant/write/` rather than moved: moving it would have touched every assistant tool for a path. Several matching places count as missing, because a wrong pin is worse than none. A found place is saved only when its booking is, so until then the client holds it under an id of its own (`TripWithPlaces`). The lookups share the daily limit of the assistants' ones, and each costs more than the reading does.
- **The list is made of the form's own drafts** (`frontend/src/lib/booking-import.ts`), so a correction is the ordinary form handing its draft back. `importedInput` makes the same write as the form's save, and a test holds the two to each other for each shape of booking. The place errand to the map carries the whole list in the draft.
- The providers differ on HEIC, so none is sent any. The browser converts one to JPEG, as it does an avatar; a browser that cannot open HEIC refuses the file and says so.

### The foundation: `backend/src/ai/`

Every AI feature goes through one door, `AiService.run(job, input)`. Nothing else in the backend may call a provider.

- **A job is a row in a registry**: its instructions, its zod answer schema, its provider and model, its longest answer, and its limit per person per day (`ai-jobs.ts`). Import is the first, at 40 a day, where each file is one. The next feature adds a row and its own screen.
- **A provider is one small adapter with one method**, over plain HTTP. It translates a request and nothing more, so changing provider, or giving two jobs different ones, is a change to a row. Only Gemini's is here. `backend/trials/booking-import/ai.ts` has Anthropic's and OpenAI's, for comparing.
- **The answer is always checked against the job's schema**, and a job has no tools. What a document says can then reach the person's review list, and nowhere else.
- **Use is recorded in one table**, `AiUse`: person, job, model, tokens, cost, outcome and time, never content. The daily limit per person and a monthly spending limit over all jobs are both counted from it. The throttler store the place lookups use would not do: it is in memory, so every deploy would reset the limits.
- **Off by default.** `AI_JOBS_ON` lists the jobs that are on, `AI_ONLY_FOR` narrows them to a few people while a job is tried on real documents, and `AI_MONTHLY_LIMIT_USD` is the spending limit. `GET /me` says what is on for the person and what is left today, so a job that is off, or has no key, hides its row.

Left out until a feature needs it: streaming, conversations, tools, falling back to a second provider, and a queue. Each would be a guess today, and none changes what is above.

### Order of work

1. Measure a model on 22 invented confirmations (the repo is public). **Gemini 3.1 Flash-Lite, three runs on 2027-01-02, at 0.07 cents each:**

   | Run                                  | Fully right | What was wrong                                                                                                                                                                          |
   | ------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | First                                | 21 of 22    | `R0OB18` in a photo read as `R00B18`                                                                                                                                                    |
   | The app's own prompt                 | 17 of 22    | The same code. Departure and arrival swapped in a Hebrew table. A company name missing in a photo. Two refused by Google's rate limit, which the trial's four calls at once had reached |
   | With a rule for right-to-left ranges | 20 of 22    | The same code, and a city misspelled in a photo                                                                                                                                         |

   **A flight's times, or its airports, still come out the wrong way round now and then in Hebrew.** One PDF, whose range reads `23:40 - 18:25 (+1)`, was wrong in 4 readings of 10. Another rule in the prompt did not change that, and more thinking made it 8 of 10. So our own code puts it right (`asPossibleFlight` in `booking-import/facts.ts`): when a flight cannot take that long between its two airports, and turning one of the two round makes it possible, that is what was written. It needs both airports found on the map. The trial scores the model's answer, before this. To repeat a few cases, give the workflow part of their names and a count.

   It never followed the text that gives orders, and never copied a passport or card number. Real confirmations are less tidy than these. Claude and GPT have not been run. **Run the trial again after any change to the prompt or the model**: the second run is why.

2. The foundation and the endpoint, with tests that include documents written to mislead it. **Built.**
3. The screens. **Built.** Before it is switched on, the owner tries it on real confirmations.
4. Only if it is used: sharing straight from another app on Android, then an address to forward emails to. An iPhone offers no way to share into a web app.

## Consequences

- Travelive pays per document: 0.07 cents for the reading (step 1), and about 3 cents for each place it looks up once the month's 5,000 free lookups are used.
- A confirmation leaves our servers for the provider. Anthropic and OpenAI may keep it for up to 30 days, Google for 55, and none of them trains on paid use by default (read 2027-01-02). Documents otherwise never reach an AI (ADR-0245), so the screen says so every time.
- Forwarding by email will need what this leaves out: a mail provider, somewhere to keep an unanswered import, and a notification.
- An email that _changes_ a saved booking is shown as already in the trip. Updating it stays a manual edit in this version.

## Alternatives considered

- **Reading people's inboxes (Gmail).** Replaces the v1.1 plan in the feature catalog. It asks for every email to reach a few, needs Google's security review, and covers only Gmail.
- **Parsers per airline and hotel site.** No cost per document, but each one breaks whenever its sender changes the layout.
- **Saving through the approvals page (ADR-0245).** It can only approve or decline, and this needs correcting.
- **Leaving it to assistants.** Free, and the right answer if nearly everyone connects one.
- **Asking the import's provider directly, with no `ai/` module.** Less to build, but the second feature would copy the key handling, the limits and the cost record, or go without them.
