import { Injectable } from '@nestjs/common';
import {
  addDays,
  BOOKING_TYPE,
  eventsOnDate,
  matchesAnyTerm,
  TASK_STATUS,
  tripDates,
  type BookingType,
} from '@waypoint/shared';
import { z } from 'zod';
import { tripToday } from '../../common/trip-day.util';
import { bookingsUrl, eventUrl, mapUrl, tripUrl } from '../../notifications/notify-copy';
import { PrismaService } from '../../prisma/prisma.service';
import {
  defineTool,
  type AssistantCaller,
  type AssistantTool,
  type AssistantToolSource,
} from '../assistant-tool';
import { assistantTrips, chooseTrip, tripQuestion, type AssistantTrip } from '../trip-choice';
import { BOOKINGS_CARD } from '../cards/bookings-card';
import { DAY_CARD } from '../cards/day-card';
import { MAP_CARD } from '../cards/map-card';
import { TRIP_CARD } from '../cards/trip-card';
import { appUrl } from '../oauth/oauth-metadata';
import { cleanerForTrips } from './clean-text';
import { mapAnswer } from './map-answer';
import { recentChanges } from './recent-changes';
import { TripView } from './trip-view';

type Json = Record<string, unknown>;

const MAX_RESULTS = 30;
const DEFAULT_CHANGE_DAYS = 3;
const MAX_CHANGE_DAYS = 30;

const trip = z
  .string()
  .max(200)
  .optional()
  .describe(
    'The trip’s id, name or destination. Leave it out unless the person said which trip: the current or only upcoming one is used.',
  );
const NO_CHANGES = 'Reads only.';
const day = z
  .union([z.enum(['today', 'tomorrow']), z.iso.date()])
  .describe('YYYY-MM-DD, or "today" or "tomorrow", which are read in the trip’s own timezone.');
const oneDay = z.object({ trip, date: day.default('today') });
const bookingsAsked = z.object({
  trip,
  type: z.enum(Object.values(BOOKING_TYPE) as [BookingType, ...BookingType[]]).optional(),
});
const SHOWN = 'Call it once. In an app without cards, write the answer out yourself.';

/** Every read an assistant has (ADR-0245). Each answer names its trip. */
@Injectable()
export class AssistantReadTools implements AssistantToolSource {
  constructor(private readonly prisma: PrismaService) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: 'list_trips',
        title: 'List trips',
        description: `The person’s trips, with dates and whether each is past, happening now or upcoming. ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({}),
        run: (caller) => this.listTrips(caller),
      }),
      defineTool({
        name: 'get_trip',
        title: 'Trip overview',
        description: `One trip at a glance: every day with its plans, bookings that have no date, ideas not scheduled yet, open tasks, general notes and who is going. Start here for questions about the whole trip or about free days. Use get_day for addresses and notes. When the person wants to see the trip, use show_trip. ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({ trip }),
        run: (caller, input) => this.about(caller, input.trip, (view) => this.overview(view)),
      }),
      defineTool({
        name: 'get_day',
        title: 'One day’s plan',
        description: `Everything planned for one day, with times, places, bookings, notes and tasks due. Times are the local time there. For your own work, such as comparing days. When the person wants to see a day, use show_day. ${NO_CHANGES}`,
        permission: 'read',
        input: oneDay,
        run: (caller, input) =>
          this.about(caller, input.trip, (view) => this.day(view, input.date)),
      }),
      // Apart from `get_day` because an app draws a card for EVERY call: planning a week would
      // put seven in the chat.
      defineTool({
        name: 'show_day',
        title: 'Show a day',
        description: `Shows the person one day’s plan as a card in the chat, and gives you the same facts as get_day. Use it when they ask what is planned for a day, such as "what are we doing tomorrow?". ${SHOWN} ${NO_CHANGES}`,
        permission: 'read',
        input: oneDay,
        card: DAY_CARD,
        run: (caller, input) =>
          this.about(caller, input.trip, (view) => {
            const day = this.day(view, input.date);
            return { ...day, openInTravelive: appUrl(eventUrl(view.trip.id, day.date)) };
          }),
      }),
      defineTool({
        name: 'show_trip',
        title: 'Show the trip',
        description: `Shows the person the whole trip day by day as a card in the chat, and gives you the same facts as get_trip. Use it when they ask to see the trip or its schedule, such as "what does our trip look like?". ${SHOWN} ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({ trip }),
        card: TRIP_CARD,
        run: (caller, input) =>
          this.about(caller, input.trip, (view) => ({
            ...this.overview(view),
            openInTravelive: appUrl(tripUrl(view.trip.id)),
          })),
      }),
      defineTool({
        name: 'search_trip',
        title: 'Search a trip',
        description: `Finds plans, bookings, ideas, places, notes and tasks that contain every word given. People often write in Hebrew, so if nothing is found try the word in the trip’s language. ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({ trip, query: z.string().trim().min(1).max(200) }),
        run: (caller, input) =>
          this.about(caller, input.trip, (view) => this.search(view, input.query)),
      }),
      defineTool({
        name: 'list_bookings',
        title: 'List bookings',
        description: `Flights, hotels and other bookings, with times and places. Confirmation codes, WiFi and room numbers are listed under hiddenFromAssistants unless the person and a trip admin both allowed them. The person can still see those in Travelive. When they want to see their bookings, use show_bookings. ${NO_CHANGES}`,
        permission: 'read',
        input: bookingsAsked,
        run: (caller, input) =>
          this.about(caller, input.trip, (view) => this.bookings(view, input.type)),
      }),
      defineTool({
        name: 'show_bookings',
        title: 'Show bookings',
        description: `Shows the person their flights, hotels and other bookings as a card in the chat, and gives you the same facts as list_bookings. Use it when they ask what is booked, such as "what flights do we have?". ${SHOWN} ${NO_CHANGES}`,
        permission: 'read',
        input: bookingsAsked,
        card: BOOKINGS_CARD,
        run: (caller, input) =>
          this.about(caller, input.trip, (view) => ({
            ...this.bookings(view, input.type),
            openInTravelive: appUrl(bookingsUrl(view.trip.id)),
          })),
      }),
      defineTool({
        name: 'show_map',
        title: 'Show places on a map',
        description: `Shows the person where things are, as a map card in the chat: one day’s places in order, or every place of the trip by day when no date is given. Use it when they ask to see a day or the trip on a map, or where things are. You get the same places with their addresses. ${SHOWN} ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({ trip, date: day.optional() }),
        card: MAP_CARD,
        run: (caller, input) =>
          this.about(caller, input.trip, async (view) => {
            const date = input.date && dateIn(view, input.date);
            return {
              ...(await mapAnswer(view, date)),
              openInTravelive: appUrl(mapUrl(view.trip.id, date)),
            };
          }),
      }),
      defineTool({
        name: 'recent_changes',
        title: 'What changed recently',
        description: `Who added, changed or deleted what in a trip lately, and whether an assistant did it for them. Says which fields changed, not the old values. ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({
          trip,
          days: z.number().int().min(1).max(MAX_CHANGE_DAYS).default(DEFAULT_CHANGE_DAYS),
        }),
        run: (caller, input) =>
          this.withTrip(caller, input.trip, async (chosen) => {
            const since = new Date(Date.now() - input.days * 24 * 60 * 60 * 1000);
            const clean = await cleanerForTrips(this.prisma, [chosen.id]);
            return {
              trip: { id: chosen.id, name: clean(chosen.name) },
              since: since.toISOString(),
              timezone: chosen.timezone,
              ...(await recentChanges(this.prisma, caller, chosen, since)),
            };
          }),
      }),
    ];
  }

  /** Runs `answer` on the trip that is meant, or answers with the question to ask. */
  private async withTrip(
    caller: AssistantCaller,
    named: string | undefined,
    answer: (trip: AssistantTrip) => Promise<Json>,
  ): Promise<Json> {
    const trips = await assistantTrips(this.prisma, caller);
    const choice = chooseTrip(trips, named, new Date());
    if (choice.kind === 'chosen') return answer(choice.trip);
    return tripQuestion(
      choice,
      await cleanerForTrips(
        this.prisma,
        trips.map((t) => t.id),
      ),
    );
  }

  private about(
    caller: AssistantCaller,
    named: string | undefined,
    answer: (view: TripView) => Json | Promise<Json>,
  ): Promise<Json> {
    return this.withTrip(caller, named, async (chosen) => {
      const view = await TripView.load(this.prisma, caller, chosen);
      return { trip: view.header(), ...(await answer(view)) };
    });
  }

  private async listTrips(caller: AssistantCaller): Promise<Json> {
    const trips = await assistantTrips(this.prisma, caller);
    if (trips.length === 0) return tripQuestion({ kind: 'no-trips' }, () => undefined);
    const clean = await cleanerForTrips(
      this.prisma,
      trips.map((t) => t.id),
    );
    const now = new Date();
    return {
      trips: trips.map((t) => {
        const today = tripToday(t.timezone, now);
        return {
          id: t.id,
          name: clean(t.name),
          destination: clean(t.destination),
          startDate: t.startDate,
          endDate: t.endDate,
          when: today < t.startDate ? 'upcoming' : today > t.endDate ? 'past' : 'now',
        };
      }),
    };
  }

  private overview(view: TripView): Json {
    const { trip: facts, events, bookings } = view;
    // A flight home can land after the last day, so the plans' own dates count too.
    const dates = [
      ...new Set([...tripDates(facts.startDate, facts.endDate), ...events.map((e) => e.date)]),
    ].sort();
    const scheduled = new Set(events.map((event) => event.bookingId));
    return {
      destination: view.clean(facts.destination),
      startDate: facts.startDate,
      endDate: facts.endDate,
      today: tripToday(facts.timezone, new Date()),
      timezone: facts.timezone,
      currency: view.settings.currency,
      travellers: view.memberIds.map((id) => view.memberName(id)),
      // A stay of several nights is listed once, on the day it starts, with its `endDate`.
      days: dates.map((date) => ({
        date,
        plans: events.filter((e) => e.date === date).map((e) => view.eventLine(e)),
      })),
      bookingsWithoutDate: bookings.filter((b) => !scheduled.has(b.id)).map((b) => view.booking(b)),
      ideas: view.ideas.map((idea) => view.idea(idea)),
      openTasks: view.tasks
        .filter((task) => task.status === TASK_STATUS.OPEN)
        .map((task) => view.task(task)),
      generalNotes: view.notes
        .filter((n) => !n.eventId && !n.bookingId && !n.placeId && !n.maybeItemId)
        .map((note) => view.note(note)),
    };
  }

  private bookings(view: TripView, type?: BookingType): Json {
    return {
      bookings: view.bookings
        .filter((booking) => !type || booking.type === type)
        .map((booking) => view.booking(booking)),
    };
  }

  private day(view: TripView, asked: string): Json & { date: string } {
    const date = dateIn(view, asked);
    return {
      date,
      today: dateIn(view, 'today'),
      insideTrip: view.trip.startDate <= date && date <= view.trip.endDate,
      plans: eventsOnDate(view.events, date).map((event) => view.event(event)),
      ideasForThisDay: view.ideas.filter((i) => i.targetDate === date).map((i) => view.idea(i)),
      tasksDue: view.tasks
        .filter((task) => view.taskDue(task)?.slice(0, 10) === date)
        .map((task) => view.task(task)),
    };
  }

  /** Matches the CLEANED answer, never the stored row. Otherwise a search for a guessed code
   *  would confirm it by finding something. */
  private search(view: TripView, query: string): Json {
    const words = query.split(/\s+/u);
    const matches = (item: Json) => {
      const terms = textsIn(item);
      return words.every((word) => matchesAnyTerm(word, terms));
    };
    const scheduled = new Set(view.events.map((event) => event.bookingId));
    const found = [
      ...view.events.map((e) => ({ kind: 'plan', ...view.event(e) })),
      ...view.bookings
        .filter((b) => !scheduled.has(b.id))
        .map((b) => ({ kind: 'booking', ...view.booking(b) })),
      ...view.ideas.map((i) => ({ kind: 'idea', ...view.idea(i) })),
      ...view.places.map((p) => ({ kind: 'place', ...view.placeFacts(p) })),
      ...view.notes.map((n) => ({ kind: 'note', ...view.note(n) })),
      ...view.tasks.map((t) => ({ kind: 'task', ...view.task(t) })),
    ].filter(matches);
    return { results: found.slice(0, MAX_RESULTS), more: found.length > MAX_RESULTS };
  }
}

function dateIn(view: TripView, asked: string): string {
  const today = tripToday(view.trip.timezone, new Date());
  return asked === 'today' ? today : asked === 'tomorrow' ? addDays(today, 1) : asked;
}

const NOT_SEARCHED = new Set([
  'id',
  'eventId',
  'kind',
  'status',
  'by',
  'confirmationCode',
  'wifi',
  'room',
  'hiddenFromAssistants',
]);

function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    NOT_SEARCHED.has(key) ? [] : textsIn(inner),
  );
}
