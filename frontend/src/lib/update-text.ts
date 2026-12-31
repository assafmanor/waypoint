// One line of the updates page, in words (ADR-0245). Pure, so the grammar is testable.
import type { UpdateItem, UpdateLine, UpdateMoment } from '@waypoint/shared';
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

function movedText(item: UpdateItem, today: string): string {
  const { edge, from, to } = item.moved!;
  const when = momentAfterTo(to, from, today);
  if (item.bookingType === 'hotel') {
    return w.edgeMovedTo(nameOf(item), edge === 'start' ? w.checkIn : w.checkOut, when);
  }
  return edge === 'end' ? w.edgeMovedTo(nameOf(item), w.end, when) : w.movedTo(nameOf(item), when);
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
  const { date, time } = item.start;
  const day = dayWord(date, today);
  return `${text}, ${time ? w.dayAt(day, ltrIsolate(time)) : day}`;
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

export interface LineText {
  text: string;
  /** What the line counted instead of naming, or empty when it said it all. */
  detail: string[];
}

export function lineText(line: UpdateLine, today: string): LineText {
  const { items, counts, day } = line;
  if (counts.length === 0) return { text: w.nothingNamed, detail: [] };
  if (items.length === 1) return { text: itemText(items[0], today), detail: [] };

  const kinds = parts(line);
  const detail =
    items.length > 0
      ? items.map((item) => itemText(item, today))
      : counts.map((c) => w.detail(c.action, c.entityType, c.bookingType, c.count));
  if (kinds.length === 1) {
    const { action, entityType, count } = kinds[0];
    const many = w.many(action, entityType, count);
    const text = day ? w.onDay(many, dayWord(day, today)) : many;
    // A move is not told by its name alone, so only the plain kinds are named in the line.
    if (items.length > 0 && items.length <= NAMED_IN_LINE && action !== 'moved') {
      return { text: `${text}: ${items.map(nameOf).join(', ')}`, detail: [] };
    }
    // Opening "20 plans added" to say "20 plans added" would be a door to nothing.
    return { text, detail: items.length > 0 || counts.length > 1 ? detail : [] };
  }
  const said = kinds.slice(0, PARTS_IN_LINE).map((k) => w.part(k.action, k.entityType, k.count));
  const text = said.join(', ') + (kinds.length > PARTS_IN_LINE ? ` ${w.more}` : '');
  return { text: day ? w.dayOf(dayWord(day, today), text) : text, detail };
}

/** Both ends of a move, for the question before undoing it. */
export function movedFromTo(item: UpdateItem, today: string): { from: string; to: string } | null {
  if (!item.moved) return null;
  const { from, to } = item.moved;
  const sameDay = from.date === to.date && from.time && to.time;
  const say = ({ date, time }: UpdateMoment) =>
    sameDay
      ? ltrIsolate(time!)
      : time
        ? w.dayAt(dayWord(date, today), ltrIsolate(time))
        : dayWord(date, today);
  return { from: say(from), to: say(to) };
}
