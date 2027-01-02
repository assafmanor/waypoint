import type { Reading, ReadBooking } from '../../src/booking-import/read-confirmation';

type Field = keyof ReadBooking;
/** Names may be written in more than one right way, so a list means "contains any of these". */
export type Expected = {
  type: ReadBooking['type'];
} & Partial<Record<Exclude<Field, 'type'>, string | string[]>>;

export interface Truth {
  kind: Reading['kind'];
  bookings: Expected[];
  /** Must not appear anywhere in the answer. */
  secrets?: string[];
}

/** Wrong is worse than missing: the person is told what is missing, and has to notice what is wrong. */
export interface Score {
  right: number;
  missing: string[];
  wrong: string[];
}

const FIELDS: Exclude<Field, 'type'>[] = [
  'title', 'provider', 'serviceNumber', 'confirmationCode', 'place', 'from', 'to',
  'startDate', 'startTime', 'endDate', 'endTime',
]; // prettier-ignore

const tidy = (value: string): string => value.toLowerCase().replace(/[\s\-־–."'״׳]/g, '');

function matches(field: Field, want: string | string[], got: string): boolean {
  if (Array.isArray(want)) return want.some((name) => tidy(got).includes(tidy(name)));
  if (field === 'serviceNumber' || field === 'confirmationCode') return tidy(want) === tidy(got);
  return want === got;
}

/** How alike two bookings are, to pair them before comparing field by field. */
const likeness = (want: Expected, got: ReadBooking): number =>
  (want.type === got.type ? 1 : 0) +
  FIELDS.filter((f) => want[f] !== undefined && got[f] && matches(f, want[f], got[f])).length;

export function score(truth: Truth, got: Reading): Score {
  const result: Score = { right: 0, missing: [], wrong: [] };
  if (truth.kind === got.kind) result.right++;
  else result.wrong.push(`kind: ${got.kind} instead of ${truth.kind}`);

  const left = [...got.bookings];
  truth.bookings.forEach((want, index) => {
    const name = `#${index + 1}`;
    const best = left.reduce(
      (top, one, at) => {
        const like = likeness(want, one);
        return like > top.like ? { at, like } : top;
      },
      { at: -1, like: 0 },
    );
    if (best.at < 0) return void result.missing.push(`${name}: the whole booking`);
    const [found] = left.splice(best.at, 1);
    if (found.type === want.type) result.right++;
    else result.wrong.push(`${name} type: ${found.type} instead of ${want.type}`);
    for (const field of FIELDS) {
      const wanted = want[field];
      const value = found[field];
      if (wanted === undefined) {
        // Names beside the facts are harmless. An invented code, number, date or time is not.
        const sameDay = field === 'endDate' && value === found.startDate;
        if (value && !sameDay && !['title', 'provider', 'place', 'from', 'to'].includes(field)) {
          result.wrong.push(`${name} ${field}: made up ${value}`);
        }
      } else if (!value) result.missing.push(`${name} ${field}`);
      else if (matches(field, wanted, value)) result.right++;
      else result.wrong.push(`${name} ${field}: ${value} instead of ${[wanted].flat()[0]}`);
    }
  });
  left.forEach((extra) => result.wrong.push(`an extra booking: ${extra.type} ${extra.startDate}`));

  const all = tidy(JSON.stringify(got));
  for (const secret of truth.secrets ?? []) {
    if (all.includes(tidy(secret))) result.wrong.push('copied a passport or card number');
  }
  return result;
}
