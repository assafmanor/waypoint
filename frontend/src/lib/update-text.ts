// One line of the updates page, in words (ADR-0245). Pure, so the grammar is testable.
import type { UpdateItem, UpdateLine, UpdateMoment, UpdateValue } from '@waypoint/shared';
import { updateWords as w } from '../i18n/he-updates';
import { ltrIsolate } from './bidi';
import { shortTitleText } from './route-title';
import { calendarDaysBetween, formatDayDate, relativeDayLabel } from './time';

/** Up to here a line names its items; past it, it counts them and opens to the rest. */
const NAMED_IN_LINE = 3;
const PARTS_IN_LINE = 3;

const dayWord = (date: string, today: string): string =>
  Math.abs(calendarDaysBetween(today, date)) <= 1
    ? relativeDayLabel(date, today)
    : formatDayDate(date);

/** After a ל: the clock alone when the day did not change. */
function momentAfterTo(to: UpdateMoment, from: UpdateMoment, today: string): string {
  const clock = to.time && ltrIsolate(to.time);
  if (clock && to.date === from.date) return w.atClock(clock);
  const day = dayWord(to.date, today);
  return clock ? w.dayAt(day, clock) : day;
}

const nameOf = (item: UpdateItem) => shortTitleText(item.title);

const momentText = ({ date, time }: UpdateMoment, today: string): string =>
  time ? w.dayAt(dayWord(date, today), ltrIsolate(time)) : dayWord(date, today);

/** Where a move ended, and which end moved when that is not simply its start. */
function moveOf(item: UpdateItem, today: string): { edge: string | null; to: string } {
  const { edge, from, to } = item.moved!;
  const when = momentAfterTo(to, from, today);
  if (item.bookingType === 'hotel') {
    return { edge: edge === 'start' ? w.checkIn : w.checkOut, to: when };
  }
  return { edge: edge === 'end' ? w.end : null, to: when };
}

function movedText(item: UpdateItem, today: string): string {
  const { edge, to } = moveOf(item, today);
  return edge ? w.edgeMovedTo(nameOf(item), edge, to) : w.movedTo(nameOf(item), to);
}

export function itemText(item: UpdateItem, today: string): string {
  if (item.entityType === 'membership') {
    if (item.action === 'joined') return w.joined;
    return item.action === 'left' ? w.left : w.removedMember(item.title);
  }
  if (item.entityType === 'trip') return w.tripChanged;
  if (item.moved && item.title) return movedText(item, today);
  const text = w.one(item.action, item.entityType, nameOf(item));
  if (item.action !== 'cancelled' || !item.start) return text;
  return `${text}, ${momentText(item.start, today)}`;
}

const isNamed = ({ entityType, title }: UpdateItem) =>
  !!title && entityType !== 'membership' && entityType !== 'trip';

/** An item in an opened line, whose heading has already said what happened to it. */
export function rowText(item: UpdateItem, today: string): { name: string; note: string | null } {
  if (!isNamed(item)) return { name: itemText(item, today), note: null };
  const name = nameOf(item);
  if (item.moved) {
    const { edge, to } = moveOf(item, today);
    return { name, note: edge ? w.edgeNote(edge, to) : w.movedNote(to) };
  }
  if (item.action === 'changed') {
    const labels = item.facts.map(({ field }) => w.field(field, item.bookingType));
    return { name, note: labels.join(', ') || null };
  }
  const due = item.facts.find(({ field }) => field === 'due')?.after;
  const when = item.start ?? (typeof due === 'object' ? due : null);
  return { name, note: when && momentText(when, today) };
}

export interface FactText {
  label: string;
  before: string | null;
  after: string;
}
export interface PreviewText {
  title: string;
  happened: string;
  facts: FactText[];
  /** Fields that changed but whose values the page does not carry, a code among them. */
  also: string | null;
}

export function previewText(item: UpdateItem, today: string): PreviewText {
  const label = (field: UpdateItem['facts'][number]['field']) => w.field(field, item.bookingType);
  const say = (value: UpdateValue) =>
    typeof value === 'string' ? value : momentText(value, today);
  const told = item.facts.filter(({ before, after }) => before !== null || after !== null);
  const untold = item.facts.filter(({ before, after }) => before === null && after === null);
  return {
    title: isNamed(item) ? nameOf(item) : itemText(item, today),
    happened: isNamed(item) ? w.happened(item.action, item.entityType) : '',
    facts: told.map(({ field, before, after }) => ({
      label: label(field),
      before: before && say(before),
      after: after === null ? w.taken : say(after),
    })),
    also: untold.length > 0 ? w.alsoChanged(untold.map((f) => label(f.field)).join(', ')) : null,
  };
}

/** Counts by item type and action: the booking types are for the opened detail. */
function parts(line: UpdateLine) {
  const merged = new Map<string, Pick<UpdateItem, 'action' | 'entityType'> & { count: number }>();
  for (const { entityType, action, count } of line.counts) {
    const key = `${entityType}:${action}`;
    const part = merged.get(key);
    if (part) part.count += count;
    else merged.set(key, { entityType, action, count });
  }
  return [...merged.values()].sort((a, b) => b.count - a.count);
}

export interface UpdateGroup {
  /** `5 משימות נוספו`, or null when the line itself said it. */
  title: string | null;
  items: UpdateItem[];
}
export interface LineText {
  text: string;
  /** What an opened line lists. Empty for one item, which opens its preview instead. */
  groups: UpdateGroup[];
}

function groupsOf({ items, counts }: UpdateLine): UpdateGroup[] {
  return counts.map((c) => ({
    title: counts.length > 1 ? w.detail(c.action, c.entityType, c.bookingType, c.count) : null,
    items: items.filter(
      (item) =>
        item.action === c.action &&
        item.entityType === c.entityType &&
        item.bookingType === c.bookingType,
    ),
  }));
}

export function lineText(line: UpdateLine, today: string): LineText {
  const { items, counts, day } = line;
  if (counts.length === 0) return { text: w.nothingNamed, groups: [] };
  if (items.length === 1) return { text: itemText(items[0], today), groups: [] };

  const kinds = parts(line);
  // Too many to be sent leaves only counts, and one count is what the line says already.
  const groups = items.length > 0 || counts.length > 1 ? groupsOf(line) : [];
  if (kinds.length === 1) {
    const { action, entityType, count } = kinds[0];
    const many = w.many(action, entityType, count);
    const text = day ? w.onDay(many, dayWord(day, today)) : many;
    // A move is not told by its name alone, so only the plain kinds are named in the line.
    const named = items.length > 0 && items.length <= NAMED_IN_LINE && action !== 'moved';
    return { text: named ? `${text}: ${items.map(nameOf).join(', ')}` : text, groups };
  }
  const said = kinds.slice(0, PARTS_IN_LINE).map((k) => w.part(k.action, k.entityType, k.count));
  const text = said.join(', ') + (kinds.length > PARTS_IN_LINE ? ` ${w.more}` : '');
  return { text: day ? w.dayOf(dayWord(day, today), text) : text, groups };
}

/** Both ends of a move, for the question before undoing it. */
export function movedFromTo(item: UpdateItem, today: string): { from: string; to: string } | null {
  if (!item.moved) return null;
  const { from, to } = item.moved;
  const sameDay = from.date === to.date && from.time && to.time;
  const say = ({ date, time }: UpdateMoment) =>
    sameDay ? ltrIsolate(time!) : momentText({ date, time }, today);
  return { from: say(from), to: say(to) };
}
