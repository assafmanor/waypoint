import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  EVENT_KIND,
  EVENT_STATUS,
  TASK_STATUS,
  type ApprovalField,
  type MaybeItem,
  type Note,
  type Task,
  type TripEvent,
} from '@waypoint/shared';
import type { z } from 'zod';
import { ASSISTANT_FREE_EDITS, DEFAULT_ASSISTANT_FREE_EDITS, envInt } from '../../common/env';
import { PrismaService } from '../../prisma/prisma.service';
import { toMaybeItemDto, toNoteDto, toTaskDto } from '../../trips/trips.mapper';
import type { GrantableEntity } from '../assistant-context';
import type { AssistantCaller, AssistantTool } from '../assistant-tool';
import { assistantTrips, chooseTrip } from '../trip-choice';
import { assertNewTimes, newEventTimes } from '../write/event-times';
import {
  assertHasContent,
  changedDeadline,
  deadline,
  hostOf,
  type HostInput,
  ListToolsService,
  type newNoteInput,
  type newTaskInput,
  type noteChangeInput,
  type taskChangeInput,
} from '../write/list-tools.service';
import type { PlaceInput } from '../write/place-finder.service';
import {
  assertInTrip,
  eventPatch,
  PlanToolsService,
  type eventChangeInput,
  type newEventInput,
  type newIdeaInput,
} from '../write/plan-tools.service';
import { ToolProblem } from '../write/tool-problem';
import { WriteTripService } from '../write/write-trip.service';
import { describeChange, type Subject } from './approval-facts';
import { ApprovalsService } from './approvals.service';
import { eachOf, waitingAnswer } from './booking-tools.service';
import { ChangePlannerService, Draft } from './change-planner.service';

/** How long an edit counts. A first guess, like the number in `env.ts`. */
const WINDOW_MS = 5 * 60 * 1000;
/** A trip this young, with nobody else in it, is being built rather than edited. */
const NEW_TRIP_MS = 24 * 60 * 60 * 1000;

class NothingChanges extends Error {}

/** Shows one item in the draft, and gives it back with its place settled. */
type Preview = (draft: Draft, item: never) => Promise<object>;
interface Holdable {
  /** Where the call keeps its list. Missing when the call is one item. */
  list?: string;
  preview: Preview;
}

/**
 * **Holds a large edit until the person says yes** (ADR-0245). An assistant that ignores what it
 * is told would otherwise rewrite a trip in half a minute, so the count is kept here: per
 * connection and trip, over the calls of the last minutes, since many small calls are one large
 * edit too.
 */
@Injectable()
export class LargeEditsService {
  private readonly holdable: Record<string, Holdable>;
  /** In memory, like the place options: a restart only starts the count again. */
  private readonly recent = new Map<string, { at: number; edits: number }[]>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: WriteTripService,
    private readonly planner: ChangePlannerService,
    private readonly approvals: ApprovalsService,
    private readonly plans: PlanToolsService,
    private readonly lists: ListToolsService,
  ) {
    this.holdable = {
      add_plans: { list: 'plans', preview: this.newPlan.bind(this) },
      change_plans: { list: 'changes', preview: this.changedPlan.bind(this) },
      add_ideas: { list: 'ideas', preview: this.newIdea.bind(this) },
      change_idea_day: { preview: this.movedIdea.bind(this) },
      add_tasks: { list: 'tasks', preview: this.newTask.bind(this) },
      change_tasks: { list: 'changes', preview: this.changedTask.bind(this) },
      add_notes: { list: 'notes', preview: this.newNote.bind(this) },
      change_note: { preview: this.changedNote.bind(this) },
    };
  }

  holds(toolName: string): boolean {
    return toolName in this.holdable;
  }

  /** Runs the tool, or asks the person first. */
  run(
    tool: AssistantTool,
    caller: AssistantCaller,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const held = this.holdable[tool.name];
    if (!held) return tool.run(caller, input);
    // One at a time for each connection: calls sent together would all find the count at zero.
    return this.inTurn(caller.connectionId, async () => {
      const named = input.trip as string | undefined;
      const choice = chooseTrip(await assistantTrips(this.prisma, caller), named, new Date());
      if (choice.kind !== 'chosen') return tool.run(caller, input); // it asks which trip
      const tripId = choice.trip.id;
      const items = held.list ? (input[held.list] as unknown[]) : [input];
      const key = `${caller.connectionId}:${tripId}`;
      const free = envInt(ASSISTANT_FREE_EDITS, DEFAULT_ASSISTANT_FREE_EDITS);
      if (this.editsOf(key) + items.length > free && !(await this.isNew(tripId))) {
        return this.ask(tool, held, caller, { ...input, trip: tripId }, items);
      }
      const result = await tool.run(caller, input);
      const edits = (result.saved as unknown[] | undefined)?.length ?? 0;
      if (edits > 0) this.recent.set(key, [...this.live(key), { at: Date.now(), edits }]);
      return result;
    });
  }

  private live(key: string) {
    const since = Date.now() - WINDOW_MS;
    const live = (this.recent.get(key) ?? []).filter(({ at }) => at > since);
    if (live.length === 0) this.recent.delete(key);
    return live;
  }

  private editsOf(key: string): number {
    return this.live(key).reduce((sum, { edits }) => sum + edits, 0);
  }

  private async isNew(tripId: string): Promise<boolean> {
    const trip = await this.prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: { createdAt: true, _count: { select: { memberships: true } } },
    });
    return trip.createdAt.getTime() > Date.now() - NEW_TRIP_MS && trip._count.memberships === 1;
  }

  private async inTurn<T>(connectionId: string, work: () => Promise<T>): Promise<T> {
    const before = this.queues.get(connectionId) ?? Promise.resolve();
    const mine = before.then(work, work);
    const settled = mine.catch(() => undefined);
    this.queues.set(connectionId, settled);
    try {
      return await mine;
    } finally {
      if (this.queues.get(connectionId) === settled) this.queues.delete(connectionId);
    }
  }

  private ask(
    tool: AssistantTool,
    { list, preview }: Holdable,
    caller: AssistantCaller,
    input: Record<string, unknown> & { trip: string },
    items: unknown[],
  ): Promise<Record<string, unknown>> {
    return this.trips.withTrip(caller, input.trip, async (trip) => {
      const draft = new Draft(trip, caller.userId);
      const settled: object[] = [];
      const notReady = await eachOf(
        items,
        (item) => {
          const { title, eventId, taskId, noteId, ideaId } = item as Record<string, unknown>;
          return title ? { title } : { id: eventId ?? taskId ?? noteId ?? ideaId };
        },
        async (item) => {
          try {
            settled.push(await preview(draft, item as never));
          } catch (err) {
            // Left out of the question: one such item must not hold up the rest.
            if (!(err instanceof NothingChanges)) throw err;
          }
        },
      );
      if (notReady.length > 0) {
        return {
          problem:
            'Nothing was saved. This is a large edit, so the person has to approve it, and they were not asked yet. Settle these first, then send all of it again.',
          notReady,
        };
      }
      if (settled.length === 0) return { problem: 'Nothing would change.' };
      const { trip: _, ...asked } = input;
      const { steps, newPlaces, items: shown } = draft;
      const { id } = await this.approvals.ask(caller, trip, asked, {
        steps,
        newPlaces,
        items: shown,
        call: { tool: tool.name, input: list ? { [list]: settled } : settled[0] } as never,
      });
      return {
        ...waitingAnswer(await this.approvals.read(caller.userId, id), trip),
        why: 'This is a large edit to a trip that is already going, so Travelive asks the person first. If there is more to change, wait for their answer before sending it.',
      };
    });
  }

  private async newPlan(draft: Draft, plan: z.output<typeof newEventInput>): Promise<object> {
    const { trip } = draft;
    assertInTrip(trip, plan.date);
    assertNewTimes(plan);
    const idea = plan.ideaId ? await this.plans.openIdea(trip, plan.ideaId) : undefined;
    const title = plan.title ?? idea?.title;
    if (!title) throw new ToolProblem('A plan needs a title.');
    const place = await this.place(draft, plan.place);
    const placeId = place.id ?? idea?.placeId ?? undefined;
    const event = {
      id: randomUUID(),
      title,
      date: plan.date,
      ...newEventTimes(plan, placeId, trip.evidence),
      category: plan.category ?? idea?.category ?? undefined,
      kind: EVENT_KIND.SOFT,
      status: EVENT_STATUS.PLANNED,
      placeId,
    } as TripEvent;
    this.show(draft, undefined, { type: 'event', event }, [
      { entityType: 'event', id: event.id },
      ...(idea ? [{ entityType: 'maybeItem' as const, ...idea }] : []),
    ]);
    return { ...plan, ...place.input };
  }

  private async changedPlan(
    draft: Draft,
    change: z.output<typeof eventChangeInput>,
  ): Promise<object> {
    const { trip } = draft;
    const event = this.plans.changeable(trip, change);
    const place = await this.place(draft, change.place);
    const patch = defined(eventPatch(trip, event, change, place.id));
    this.show(
      draft,
      { type: 'event', event },
      { type: 'event', event: { ...event, ...patch } as TripEvent },
      [{ entityType: 'event', ...event }],
    );
    return { ...change, ...place.input };
  }

  private async newIdea(draft: Draft, idea: z.output<typeof newIdeaInput>): Promise<object> {
    if (idea.day) assertInTrip(draft.trip, idea.day);
    const place = await this.place(draft, idea.place);
    const { title, category, day: targetDate } = idea;
    const next = { id: randomUUID(), title, category, targetDate, placeId: place.id } as MaybeItem;
    this.show(draft, undefined, { type: 'maybeItem', idea: next }, [
      { entityType: 'maybeItem', id: next.id },
    ]);
    return { ...idea, ...place.input };
  }

  private async movedIdea(
    draft: Draft,
    input: { ideaId: string; day: string | null },
  ): Promise<object> {
    if (input.day) assertInTrip(draft.trip, input.day);
    const row = await this.prisma.maybeItem.findFirst({
      where: { id: input.ideaId, tripId: draft.trip.id },
    });
    if (!row) throw new ToolProblem('There is no such idea in this trip.');
    const idea = toMaybeItemDto(row);
    this.show(
      draft,
      { type: 'maybeItem', idea },
      { type: 'maybeItem', idea: { ...idea, targetDate: input.day ?? undefined } },
      [{ entityType: 'maybeItem', ...row }],
    );
    return input;
  }

  private async newTask(draft: Draft, input: z.output<typeof newTaskInput>): Promise<object> {
    const { trip } = draft;
    const task = {
      id: randomUUID(),
      title: input.title,
      body: input.details,
      important: input.important ?? false,
      status: TASK_STATUS.OPEN,
      ...deadline(trip, input.dueDate, input.dueTime),
    } as Task;
    this.show(
      draft,
      undefined,
      { type: 'task', task },
      [{ entityType: 'task', id: task.id }],
      [...(await this.hostField(draft, input)), ...(input.forMe ? [added('assignee', 'me')] : [])],
    );
    return input;
  }

  private async changedTask(
    draft: Draft,
    change: z.output<typeof taskChangeInput>,
  ): Promise<object> {
    const { trip } = draft;
    const row = await this.lists.changeableTask(trip, change);
    const task = toTaskDto(row);
    const { title, details, dueDate, dueTime, important, done } = change;
    const next = {
      ...task,
      ...defined({
        title,
        body: details,
        ...changedDeadline(trip, row, dueDate, dueTime),
        important,
        ...(done !== undefined && { status: done ? TASK_STATUS.DONE : TASK_STATUS.OPEN }),
      }),
    } as Task;
    this.show(draft, { type: 'task', task }, { type: 'task', task: next }, [
      { entityType: 'task', ...row },
    ]);
    return change;
  }

  private async newNote(draft: Draft, input: z.output<typeof newNoteInput>): Promise<object> {
    assertHasContent(input);
    const { title, text: body, url } = input;
    const note = { id: randomUUID(), title, body, url } as Note;
    this.show(
      draft,
      undefined,
      { type: 'note', note },
      [{ entityType: 'note', id: note.id }],
      await this.hostField(draft, input),
    );
    return input;
  }

  private async changedNote(
    draft: Draft,
    change: z.output<typeof noteChangeInput>,
  ): Promise<object> {
    const { note: row, next } = await this.lists.changeableNote(draft.trip, change);
    const note = toNoteDto(row);
    this.show(draft, { type: 'note', note }, { type: 'note', note: { ...note, ...next } as Note }, [
      { entityType: 'note', ...row },
    ]);
    return change;
  }

  /** The lookup happens now, so that the person sees the address they approve. */
  private async place(
    draft: Draft,
    input: PlaceInput | undefined,
  ): Promise<{ id?: string; input: { place?: PlaceInput } }> {
    if (!input) return { input: {} };
    const { id, name } = await this.planner.place(draft, input, false);
    return { id, input: { place: { name: name.slice(0, 200), choice: id } } };
  }

  /** What a new task or note hangs on, by its name. */
  private async hostField({ trip }: Draft, input: HostInput): Promise<ApprovalField[]> {
    hostOf(trip, input);
    const { eventId, bookingId, ideaId, placeId } = input;
    if (!eventId && !bookingId && !ideaId && !placeId) return [];
    const name = eventId
      ? trip.evidence.events.find(({ id }) => id === eventId)?.title
      : bookingId
        ? trip.evidence.bookings.find(({ id }) => id === bookingId)?.title
        : placeId
          ? trip.evidence.places.find(({ id }) => id === placeId)?.name
          : (
              await this.prisma.maybeItem.findFirst({
                where: { id: ideaId, tripId: trip.id },
                select: { title: true },
              })
            )?.title;
    if (!name) throw new ToolProblem('What it should be attached to is not in this trip.');
    return [added('host', name)];
  }

  private show(
    draft: Draft,
    before: Subject | undefined,
    after: Subject,
    rows: { entityType: GrantableEntity; id: string; updatedAt?: Date | string }[],
    extra: ApprovalField[] = [],
  ): void {
    const view = describeChange(before, after, {
      before: draft.before,
      after: draft.trip.evidence,
    });
    if (!view) throw new NothingChanges();
    view.fields.push(...extra);
    draft.add(
      view,
      rows.map(({ entityType, id: entityId, updatedAt }) => ({
        entityType,
        entityId,
        version: updatedAt ? new Date(updatedAt).toISOString() : null,
      })),
    );
  }
}

const added = (field: string, after: string): ApprovalField => ({
  field,
  format: 'text',
  before: null,
  after,
});

const defined = <T extends object>(fields: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
