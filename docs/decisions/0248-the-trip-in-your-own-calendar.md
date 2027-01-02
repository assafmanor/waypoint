# 0248 — The trip in your own calendar

**Status:** Accepted (2027-01-02). The link is built; the Google connection is not.
**Mockup:** [`the-trip-in-your-own-calendar-v1`](../../mockups/the-trip-in-your-own-calendar-v1.html)
**Builds on:** [0003](0003-one-way-calendar-sync.md) (one way only), [0051](0051-place-normalization-and-authority.md) (where an event's place lives), [0067](0067-revocable-code-invites-and-removal-blocks.md) (a code that can be replaced), [0107](0107-per-place-timezones-and-multi-zone-time.md) (zones per place)

## Context

ADR-0003 settled the direction, and planned to write into each member's main Google calendar. The owner uses Google Calendar, "but not everybody will". So there are two ways in, both from the start.

Checked on 2027-01-02:

- **A link cannot be added on an Android phone.** Google: "You can't subscribe to a calendar in the Google Calendar app for Android, iPhone, or iPad" ([help page](https://support.google.com/calendar/answer/37100?hl=en&co=GENIE.Platform%3DAndroid)). It needs a computer, and a change is commonly reported to take 12 to 24 hours to show.
- **On an iPhone a link is one tap, into Apple's calendar only** ([Apple](https://support.apple.com/guide/iphone/use-multiple-calendars-iph3d1110d4/ios)).
- **Google has a narrower permission than the one planned.** `calendar.app.created` lets an app make its own calendars and touch only those ([scopes](https://developers.google.com/workspace/calendar/api/auth)).

## Decision

1. **A section in Trip Settings, for this person and this trip.** A switch for Google Calendar, and a row that opens the link for any other calendar. `Membership.calendarSyncEnabled` is already there for the switch.
2. **Google gets a separate calendar named after the trip**, through `calendar.app.created` and not `calendar.events`. It can be hidden or deleted in one go, and Travelive cannot see anything else. A short sheet says so before Google's own screen.
3. **Any other calendar gets a private link** (`.ics`), one per person per trip. It can be replaced, and it stops working when its owner leaves the trip. On an iPhone a button adds it to Apple Calendar, and is named for it: the first version said only "add to calendar", and opened Apple's for someone who uses Google's. The sheet gives the computer route for Google there too, and alone everywhere else.
4. **Both show the same things.** Flights and other journeys, plans with an hour, and each stay as an all-day strip across its nights. Plans with no hour, skipped plans, ideas, tasks, notes, confirmation codes and WiFi stay out.

### How it works

- **One projection, two outputs.** `calendarEntries(trip)` returns the entries. The link renders them, and Google is brought in line with them. Neither decides for itself what belongs in a calendar.
- **Google is reconciled, not notified.** A committed change marks the trip. A worker then compares the entries with `CalendarEventLink` and sends only the difference. Anything that failed is sent again on the next pass, so there is no queue to lose. `CalendarEventLink` needs a hash of what was last sent, and the membership needs the id of the calendar.
- **The link sends instants, and says the local clock in words.** Naming a zone in an `.ics` file means carrying that zone's whole rule table, and a calendar shows its own phone's time anyway. So each entry's note reads `שעון מקומי: 23:40 - 18:05`, each end from the shared zone code. Google takes a zone per end, so that connection should send it.
- **Anything held for days is an all-day strip**, a hired car as well as a stay. As a timed entry it would cover every hour of the week.
- **Turning it off deletes that calendar**, and so does leaving the trip. A finished trip keeps it.
- **A lost permission is shown on the row**, with a button to connect again. Nothing else in the app depends on it.

### Traps in the code as it is

- **Connecting must not go through the sign-in callback.** That one signs in whichever Google account was picked, so choosing another account would switch the person's Travelive user. It needs its own callback, which checks that the account is the same.
- **Signing in overwrites `AuthIdentity.scopes`** with only the sign-in scopes, which would make a connected calendar look disconnected. It has to keep what was granted.
- **An installed app on Android can receive Google's callback twice.** The sign-in callback already handles that, and the new one has to as well.

### Needed from the owner, in Google Cloud

- Turn on the Google Calendar API and add the scope to the consent screen.
- See there whether Google calls the scope sensitive. Its docs do not say. If it does, a review is needed, which Google says can take up to 10 days and asks for a video.
- Check that the app is published and not in "Testing", where Google ends a connection after 7 days.

### Order of work

1. **Built.** The projection and the link (`backend/src/calendar/`). Until the switch exists the section is one row, `הוספה ליומן`; with it, that row becomes `יומן אחר` as drawn.
2. The Google connection, behind a flag until the steps above are done.

## Consequences

- The link can be a day late, so a calendar is for seeing the trip beside the rest of life. Changes at the last minute stay the job of Travelive's notifications.
- Whoever holds a link can read the plans, as with a shared itinerary.
- An edit made in the Travelive calendar is overwritten the next time that plan changes, as in ADR-0003.

## Alternatives considered

- **Only the link.** Android users could not set it up on the phone they use the app on.
- **Only Google.** Leaves out everyone with another calendar.
- **Writing into the main calendar** (ADR-0003's plan). It asks for every event the person has, and the trip could only be removed one event at a time.
- **One Travelive calendar for all trips.** One fewer calendar in the list, but a trip could not be hidden or coloured by itself.
- **A one-time file.** It never updates, and a stale flight time is worse than none.
