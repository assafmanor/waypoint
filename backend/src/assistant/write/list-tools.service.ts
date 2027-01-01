import { Injectable } from '@nestjs/common';
import {
  authoringZone,
  currentZone,
  DAY_DEADLINE_HHMM,
  isoToTimeInput,
  TASK_STATUS,
  todayInTz,
  zonedIso,
} from '@waypoint/shared';
import { z } from 'zod';
import { NotesService } from '../../notes/notes.service';
import { PrismaService } from '../../prisma/prisma.service';
import { TasksService } from '../../tasks/tasks.service';
import { defineTool, type AssistantTool, type AssistantToolSource } from '../assistant-tool';
import {
  ASK_FIRST,
  dateInput,
  idInput,
  longTextInput,
  MAX_ITEMS,
  timeInput,
  titleInput,
  tripInput,
  urlInput,
} from './inputs';
import { BOOKING_PROBLEM, ToolProblem } from './tool-problem';
import { assertNothingHidden, WriteTripService, type WriteTrip } from './write-trip.service';

const hostInput = {
  eventId: idInput.optional().describe('Attaches it to this plan.'),
  ideaId: idInput.optional().describe('Attaches it to this idea.'),
  placeId: idInput.optional().describe('Attaches it to this place.'),
};
export const newTaskInput = z.object({
  title: titleInput,
  details: longTextInput.optional(),
  dueDate: dateInput.optional(),
  dueTime: timeInput.optional(),
  important: z.boolean().optional(),
  forMe: z
    .boolean()
    .optional()
    .describe('true makes it a task for the person asking. Otherwise it is for the whole group.'),
  ...hostInput,
});
export const taskChangeInput = z.object({
  taskId: idInput,
  title: titleInput.optional(),
  details: longTextInput.nullable().optional(),
  dueDate: dateInput.nullable().optional().describe('null removes the deadline'),
  dueTime: timeInput.nullable().optional().describe('null keeps the day without an hour'),
  important: z.boolean().optional(),
  done: z.boolean().optional(),
});
export const newNoteInput = z.object({
  title: titleInput.optional(),
  text: longTextInput.optional(),
  url: urlInput.optional(),
  ...hostInput,
});
export const noteChangeInput = z.object({
  noteId: idInput,
  title: titleInput.nullable().optional(),
  text: longTextInput.nullable().optional().describe('Replaces the whole text.'),
  url: urlInput.nullable().optional(),
});

/** Documents never reach an assistant, so neither does what hangs on one. */
const NOT_ON_DOCUMENT = { documentId: null };

/** Tasks and notes. A task can be given only to the person asking: giving one to somebody else
 *  sends them a notification in the assistant's words. */
@Injectable()
export class ListToolsService implements AssistantToolSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: WriteTripService,
    private readonly tasks: TasksService,
    private readonly notes: NotesService,
  ) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: 'add_tasks',
        title: 'Add tasks to a trip',
        description: `Adds things to do for a trip, such as packing or booking ahead, several at once. It cannot give a task to another member. ${ASK_FIRST}`,
        permission: 'plans',
        input: z.object({ trip: tripInput, tasks: z.array(newTaskInput).min(1).max(MAX_ITEMS) }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              input.tasks,
              ({ title }) => ({ title }),
              (task, id) => this.addTask(trip, caller.userId, task, id),
            ),
          ),
      }),
      defineTool({
        name: 'change_tasks',
        title: 'Change tasks in a trip',
        description: `Changes tasks or marks them done, several at once. Leave out what stays the same. ${ASK_FIRST}`,
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          changes: z.array(taskChangeInput).min(1).max(MAX_ITEMS),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              input.changes,
              ({ taskId }) => ({ id: taskId }),
              (change) => this.changeTask(trip, caller.userId, change),
            ),
          ),
      }),
      defineTool({
        name: 'add_notes',
        title: 'Add notes to a trip',
        description: `Adds notes the whole group sees, several at once. A note needs text or a link. ${ASK_FIRST}`,
        permission: 'plans',
        input: z.object({ trip: tripInput, notes: z.array(newNoteInput).min(1).max(MAX_ITEMS) }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              input.notes,
              ({ title }) => ({ title }),
              (note, id) => this.addNote(trip, caller.userId, note, id),
            ),
          ),
      }),
      defineTool({
        name: 'change_note',
        title: 'Change a note in a trip',
        description:
          'Changes the title, text or link of a note. Leave out what stays the same, and send null to clear one.',
        permission: 'plans',
        input: noteChangeInput.extend({ trip: tripInput }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              [input],
              ({ noteId }) => ({ id: noteId }),
              (change) => this.changeNote(trip, caller.userId, change),
            ),
          ),
      }),
    ];
  }

  private async addTask(
    trip: WriteTrip,
    userId: string,
    task: z.output<typeof newTaskInput>,
    id: string | undefined,
  ): Promise<Record<string, unknown>> {
    const saved = await this.tasks.create(trip.id, userId, {
      id,
      title: task.title,
      body: task.details,
      ...deadline(trip, task.dueDate, task.dueTime),
      important: task.important,
      assigneeUserId: task.forMe ? userId : undefined,
      ...hostOf(trip, task),
    });
    return { id: saved.id, title: task.title, dueDate: task.dueDate, dueTime: task.dueTime };
  }

  /** The task a change is for, once it is known to be one an assistant may change. */
  async changeableTask(trip: WriteTrip, change: z.output<typeof taskChangeInput>) {
    const { taskId, title, details, dueDate, dueTime, important, done } = change;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, tripId: trip.id, ...NOT_ON_DOCUMENT },
      include: { parent: true },
    });
    if (!task || task.parent?.documentId)
      throw new ToolProblem('There is no such task in this trip.');
    assertAnyChange({ title, details, dueDate, dueTime, important, done });
    assertNotOnBooking(trip, task);
    if (task.parent) assertNotOnBooking(trip, task.parent);
    assertNothingHidden(trip, task.title, title);
    assertNothingHidden(trip, task.body, details);
    return task;
  }

  private async changeTask(
    trip: WriteTrip,
    userId: string,
    change: z.output<typeof taskChangeInput>,
  ): Promise<Record<string, unknown>> {
    const { taskId, title, details, dueDate, dueTime, important, done } = change;
    const task = await this.changeableTask(trip, change);
    const saved = await this.tasks.update(
      trip.id,
      taskId,
      {
        title,
        body: details,
        ...changedDeadline(trip, task, dueDate, dueTime),
        important,
        ...(done !== undefined && { status: done ? TASK_STATUS.DONE : TASK_STATUS.OPEN }),
      },
      userId,
    );
    return { id: saved.id, title: trip.redact(saved.title), done: saved.status === 'done' };
  }

  private async addNote(
    trip: WriteTrip,
    userId: string,
    note: z.output<typeof newNoteInput>,
    id: string | undefined,
  ): Promise<Record<string, unknown>> {
    assertHasContent(note);
    const saved = await this.notes.create(trip.id, userId, {
      id,
      title: note.title,
      body: note.text,
      url: note.url,
      ...hostOf(trip, note),
    });
    return { id: saved.id, title: note.title };
  }

  /** The note a change is for, and all of it as it will be. */
  async changeableNote(
    trip: WriteTrip,
    { noteId, title, text, url }: z.output<typeof noteChangeInput>,
  ) {
    const note = await this.prisma.note.findFirst({
      where: { id: noteId, tripId: trip.id, ...NOT_ON_DOCUMENT },
    });
    if (!note) throw new ToolProblem('There is no such note in this trip.');
    assertAnyChange({ title, text, url });
    assertNotOnBooking(trip, note);
    assertNothingHidden(trip, note.title, title);
    assertNothingHidden(trip, note.body, text);
    assertNothingHidden(trip, note.url, url);

    // `update` clears whatever it is not given, so what stays is sent back as it was.
    const next = {
      title: title === undefined ? note.title : title,
      body: text === undefined ? note.body : text,
      url: url === undefined ? note.url : url,
      category: note.category,
    };
    if (!next.body && !next.url) throw new ToolProblem('A note needs text or a link.');
    return { note, next };
  }

  private async changeNote(
    trip: WriteTrip,
    userId: string,
    change: z.output<typeof noteChangeInput>,
  ): Promise<Record<string, unknown>> {
    const { noteId } = change;
    const { next } = await this.changeableNote(trip, change);
    await this.notes.update(trip.id, noteId, next, userId);
    return { id: noteId, ...(next.title && { title: trip.redact(next.title) }) };
  }
}

export function assertHasContent({ text, url }: { text?: string; url?: string }): void {
  if (!text && !url) throw new ToolProblem('A note needs text or a link.');
}

function assertAnyChange(fields: Record<string, unknown>): void {
  if (Object.values(fields).every((value) => value === undefined)) {
    throw new ToolProblem('Nothing to change was given.');
  }
}

/** The lock knows a note or task by its own booking. One that hangs on the booking's event is
 *  part of that booking to the people reading it, so it is turned away here. */
function assertNotOnBooking(
  trip: WriteTrip,
  { bookingId, eventId }: { bookingId?: string | null; eventId?: string | null },
): void {
  const event = eventId && trip.evidence.events.find(({ id }) => id === eventId);
  if (bookingId || (event && event.bookingId)) throw new ToolProblem(BOOKING_PROBLEM);
}

export function hostOf(
  trip: WriteTrip,
  { eventId, ideaId, placeId }: { eventId?: string; ideaId?: string; placeId?: string },
): { eventId?: string; maybeItemId?: string; placeId?: string } {
  if ([eventId, ideaId, placeId].filter(Boolean).length > 1) {
    throw new ToolProblem('Attach it to one thing only: a plan, an idea or a place.');
  }
  assertNotOnBooking(trip, { eventId });
  return { eventId, maybeItemId: ideaId, placeId };
}

export function deadline(
  trip: WriteTrip,
  date: string | undefined,
  time: string | undefined,
): { dueAt?: string; dueHasTime?: boolean } {
  if (!date) {
    if (time) throw new ToolProblem('A deadline hour needs a day.');
    return {};
  }
  const zone = authoringZone({}, { date, time }, trip.evidence);
  return { dueAt: zonedIso(date, time ?? DAY_DEADLINE_HHMM, zone), dueHasTime: Boolean(time) };
}

/** A new day keeps the hour that was set, and a new hour keeps the day. */
export function changedDeadline(
  trip: WriteTrip,
  task: { dueAt: Date | null; dueHasTime: boolean; displayTimezone: string | null },
  date: string | null | undefined,
  time: string | null | undefined,
): { dueAt?: string | null; dueHasTime?: boolean } {
  if (date === undefined && time === undefined) return {};
  if (date === null) return { dueAt: null, dueHasTime: false };
  const { crossings, primaryZone } = trip.evidence;
  const was = task.dueAt && {
    iso: task.dueAt.toISOString(),
    zone: task.displayTimezone ?? currentZone(task.dueAt.getTime(), crossings, primaryZone),
  };
  const day = date ?? (was ? todayInTz(was.zone, new Date(was.iso)) : undefined);
  const hour =
    time === undefined && was && task.dueHasTime ? isoToTimeInput(was.iso, was.zone) : time;
  if (!day || !task.displayTimezone) return deadline(trip, day, hour ?? undefined);
  return {
    dueAt: zonedIso(day, hour ?? DAY_DEADLINE_HHMM, task.displayTimezone),
    dueHasTime: Boolean(hour),
  };
}
