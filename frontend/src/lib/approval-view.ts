// What a waiting change says in words (ADR-0245): the label and value of each changed field.
import {
  categoryForBookingType,
  ENTITY_TYPE,
  eventTransitionKeys,
  type ApprovalField,
  type ApprovalItem,
  type ApprovalView,
} from '@waypoint/shared';
import { BOOKING_TYPE_ICON, DEVICE_TIMEZONE } from '../constants';
import { t } from '../i18n/he';
import { assistantCopy } from '../i18n/he-assistant';
import { BOOKING_PARAM, DAY_PARAM, EVENT_PARAM, TAB_PARAM } from '../state/nav-state';
import { ltrIsolate } from './bidi';
import { formatDayDate, formatTime, isCalendarDay, relativeDayLabel, todayInTz } from './time';
import { transitionLabel } from './transitions';

const copy = assistantCopy.approval;
const END_FIELDS: ReadonlySet<string> = new Set(['endsAt', 'endWindowStart']);

export function fieldLabel(item: ApprovalItem, field: string): string {
  const { bookingType: type } = item;
  if (type) {
    const keys = eventTransitionKeys({
      category: categoryForBookingType(type),
      icon: BOOKING_TYPE_ICON[type],
    });
    const sheet = t.index.sheet;
    const own: Record<string, string | undefined> = {
      startsAt: keys && transitionLabel(keys.startKey),
      endsAt: keys && transitionLabel(keys.endKey),
      provider: sheet.providerLabel[type],
      flightNumber: sheet.numberLabel[type],
      gate: sheet.gateLabel[type],
      confirmationCode: sheet.codeLabel,
    };
    if (own[field]) return own[field];
  }
  // A field this version has no word for is still shown: the person is approving it.
  return (copy.fields as Record<string, string>)[field] ?? copy.otherField;
}

export interface ShownValue {
  text: string;
  /** Set for a time, whose day is shown apart from its clock. */
  day?: string;
  clock: boolean;
}

export function showValue(
  item: ApprovalItem,
  field: ApprovalField,
  value: string | null | undefined,
): ShownValue {
  if (value === null || value === undefined || value === '') return { text: '-', clock: false };
  if (field.format === 'instant' && !Number.isNaN(Date.parse(value))) {
    const zone = END_FIELDS.has(field.field) ? item.endZone : item.startZone;
    return {
      text: formatTime(value, zone),
      day: formatDayDate(todayInTz(zone, new Date(value))),
      clock: true,
    };
  }
  if (field.format === 'date' && isCalendarDay(value)) {
    return { text: formatDayDate(value), clock: false };
  }
  const words = (
    { ...copy.values, category: t.iconPicker.categories } as Record<string, Record<string, string>>
  )[field.field];
  return { text: words?.[value] ?? value, clock: false };
}

/** `היום ב-13:15`, on the reader's own clock: it is about when they asked, not about the trip. */
export function whenLabel(iso: string, nowMs: number, zone = DEVICE_TIMEZONE): string {
  const day = relativeDayLabel(todayInTz(zone, new Date(iso)), todayInTz(zone, new Date(nowMs)));
  return copy.dayAt(day, ltrIsolate(formatTime(iso, zone)));
}

/** Where the approved or current thing is in the app. */
export function approvalTarget(view: ApprovalView): { to: string; label: string } {
  const trip = { to: '/', label: copy.toTrip };
  const [item] = view.items;
  if (view.items.length > 1) return trip;
  const gone = view.status === 'approved' ? item.action === 'delete' : item.changedSince?.deleted;
  if (gone) return trip;
  if (item.entityType === ENTITY_TYPE.BOOKING) {
    return { to: `/?${TAB_PARAM}=index&${BOOKING_PARAM}=${item.entityId}`, label: copy.toBooking };
  }
  const start = item.fields.find((f) => f.field === 'startsAt' && f.format === 'instant');
  const at = view.status === 'approved' ? start?.after : start?.now;
  if (item.entityType === ENTITY_TYPE.EVENT && at) {
    const day = todayInTz(item.startZone, new Date(at));
    const query = `${TAB_PARAM}=days&${DAY_PARAM}=${day}&${EVENT_PARAM}=${item.entityId}`;
    return { to: `/?${query}`, label: copy.toDay(formatDayDate(day)) };
  }
  return trip;
}
