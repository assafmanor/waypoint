import { describe, expect, it } from 'vitest';
import type { UpdateItem, UpdateLine } from '@waypoint/shared';
import { lineText, previewText, rowText } from './update-text';

const TODAY = '2027-04-06';
const item = (extra: Partial<UpdateItem> = {}): UpdateItem => ({
  entityType: 'event',
  entityId: 'e1',
  action: 'added',
  title: 'שוק נישיקי',
  bookingType: null,
  start: null,
  moved: null,
  facts: [],
  exists: true,
  ...extra,
});
const line = (items: UpdateItem[], extra: Partial<UpdateLine> = {}): UpdateLine => {
  const counts = new Map<string, UpdateLine['counts'][number]>();
  for (const { entityType, bookingType, action } of items) {
    const key = `${entityType}${bookingType}${action}`;
    counts.set(key, {
      entityType,
      bookingType,
      action,
      count: (counts.get(key)?.count ?? 0) + 1,
    });
  }
  return {
    id: 'l1',
    trip: { id: 't1', name: 'יפן' },
    actor: { id: 'u1' } as UpdateLine['actor'],
    assistant: null,
    at: '2027-04-06T10:00:00Z',
    counts: [...counts.values()],
    items,
    day: null,
    ...extra,
  };
};
/** Without the invisible marks that keep a clock in order. */
const say = (l: UpdateLine) => lineText(l, TODAY).text.replace(/[\u2066-\u2069]/g, '');
const at = (date: string, time: string | null) => ({ date, time });

describe('a line of the updates page', () => {
  it('says what happened to one item', () => {
    expect(say(line([item({ entityType: 'task', title: 'כרטיס רכבת' })]))).toBe(
      'נוספה משימה: כרטיס רכבת',
    );
    expect(say(line([item({ entityType: 'maybeItem', action: 'removed' })]))).toBe(
      'נמחק רעיון: שוק נישיקי',
    );
  });

  it('says where a move ended, and the day only when it changed', () => {
    const moved = (to: ReturnType<typeof at>, extra: Partial<UpdateItem> = {}) =>
      say(
        line([
          item({
            action: 'moved',
            moved: { edge: 'start', from: at('2027-04-12', '15:00'), to },
            ...extra,
          }),
        ]),
      );
    expect(moved(at('2027-04-12', '18:00'))).toBe('שוק נישיקי עבר ל־18:00');
    expect(moved(at('2027-04-07', '18:00'))).toBe('שוק נישיקי עבר למחר ב־18:00');
    expect(moved(at('2027-04-12', '18:00'), { entityType: 'booking', bookingType: 'hotel' })).toBe(
      'שוק נישיקי: הצ׳ק-אין עבר ל־18:00',
    );
  });

  it('says when a cancelled booking was', () => {
    const cancelled = item({
      entityType: 'booking',
      bookingType: 'flight',
      action: 'cancelled',
      title: 'טיסה LY 385',
      start: at('2027-04-07', '07:15'),
    });
    expect(say(line([cancelled]))).toBe('בוטלה הזמנה: טיסה LY 385, מחר ב־07:15');
  });

  it('names a few of one kind, and counts many', () => {
    const three = [1, 2, 3].map((n) => item({ entityId: `${n}`, title: `א${n}` }));
    expect(lineText(line(three, { day: '2027-04-07' }), TODAY)).toEqual({
      text: 'נוספו 3 תוכניות למחר: א1, א2, א3',
      groups: [{ title: null, items: three }],
    });
    const twenty = Array.from({ length: 20 }, (_, n) =>
      item({ entityType: 'booking', bookingType: n < 4 ? 'flight' : 'hotel' }),
    );
    expect(lineText(line(twenty), TODAY)).toEqual({
      text: 'נוספו 20 הזמנות',
      groups: [
        { title: '4 טיסות נוספו', items: twenty.slice(0, 4) },
        { title: '16 מלונות נוספו', items: twenty.slice(4) },
      ],
    });
    // Too many to be sent: the kinds are still worth opening.
    expect(lineText({ ...line(twenty), items: [] }, TODAY).groups).toEqual([
      { title: '4 טיסות נוספו', items: [] },
      { title: '16 מלונות נוספו', items: [] },
    ]);
  });

  it('counts a mix by kind', () => {
    const mix = [
      item({ entityId: 'a' }),
      item({ entityId: 'b' }),
      item({ entityType: 'booking', bookingType: 'hotel', action: 'cancelled' }),
    ];
    expect(say(line(mix))).toBe('2 תוכניות נוספו, הזמנה אחת בוטלה');
    expect(lineText(line(mix), TODAY).groups.flatMap((g) => g.items)).toEqual(mix);
  });

  const plain = (text: string | null) => text?.replace(/[\u2066-\u2069]/g, '');

  it('says in an opened line what its heading did not', () => {
    const note = (extra: Partial<UpdateItem>) => plain(rowText(item(extra), TODAY).note);
    const due = { field: 'due' as const, before: null, after: at('2027-04-07', null) };
    expect(note({ start: at('2027-04-07', '10:00') })).toBe('מחר ב־10:00');
    expect(note({ entityType: 'task', facts: [due] })).toBe('מחר');
    expect(note({ entityType: 'task' })).toBeUndefined();
    expect(note({ action: 'changed', facts: [{ ...due, field: 'place' }] })).toBe('מקום');
  });

  it('previews each detail from its first value to its last, and no code', () => {
    const preview = previewText(
      item({
        entityType: 'booking',
        bookingType: 'hotel',
        action: 'changed',
        facts: [
          { field: 'start', before: at('2027-04-06', '15:00'), after: at('2027-04-06', '18:00') },
          { field: 'place', before: 'גיון', after: null },
          { field: 'confirmationCode', before: null, after: null },
        ],
      }),
      TODAY,
    );
    expect(preview.happened).toBe('עודכנה הזמנה');
    expect(preview.facts.map((f) => [f.label, plain(f.before), plain(f.after)])).toEqual([
      ['צ׳ק-אין', 'היום ב־15:00', 'היום ב־18:00'],
      ['מקום', 'גיון', 'הוסר'],
    ]);
    expect(preview.also).toBe('עודכן גם: קוד אישור');
  });

  it('still says something about a request with nothing to name', () => {
    expect(say(line([]))).toBe('שינוי קטן בטיול');
  });
});
