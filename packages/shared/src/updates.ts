// The updates page (ADR-0245): requests waiting for this person, then a week of the group's
// changes, already joined into one line per burst. Every field is named here because the change
// log holds whole rows, confirmation codes included, and those must never ride along.
import { z } from 'zod';
import { approvalViewSchema, assistantUndoStatusSchema } from './assistant';
import {
  bookingTypeSchema,
  changeAssistantSchema,
  entityTypeSchema,
  eventEdgeSchema,
  idSchema,
  userSchema,
} from './entities';

/** What happened to an item over a whole burst, first value to last. */
export const updateActionSchema = z.enum([
  'added',
  'removed',
  /** A booking or a fixed event that is off, whether it was deleted or marked skipped. */
  'cancelled',
  'skipped',
  'done',
  'moved',
  'changed',
  'joined',
  'left',
]);
export type UpdateAction = z.infer<typeof updateActionSchema>;

/** A wall clock where the thing happens, so the page needs no other trip's zones. */
export const updateMomentSchema = z.object({ date: z.string(), time: z.string().nullable() });
export type UpdateMoment = z.infer<typeof updateMomentSchema>;

/** What the page may say about an item. A field without a name here is only ever `other`. */
export const updateFieldSchema = z.enum([
  'name',
  'start',
  'end',
  'day',
  'due',
  'assignee',
  'about',
  'place',
  'from',
  'to',
  'provider',
  'flightNumber',
  'gate',
  'destination',
  'firstDay',
  'lastDay',
  'confirmationCode',
  'text',
  'other',
]);
export type UpdateField = z.infer<typeof updateFieldSchema>;

export const updateValueSchema = z.union([z.string(), updateMomentSchema]);
export type UpdateValue = z.infer<typeof updateValueSchema>;

/** For an edit, one field from its first value to its last; for anything else, what the item is
 *  (or was) in `after` alone. Both null: it changed, and the page does not carry its value. */
export const updateFactSchema = z.object({
  field: updateFieldSchema,
  before: updateValueSchema.nullable(),
  after: updateValueSchema.nullable(),
});
export type UpdateFact = z.infer<typeof updateFactSchema>;

export const updateItemSchema = z.object({
  entityType: entityTypeSchema,
  entityId: idSchema,
  action: updateActionSchema,
  title: z.string(),
  bookingType: bookingTypeSchema.nullable(),
  start: updateMomentSchema.nullable(),
  /** Only for `moved`: which end moved, and between what. */
  moved: z
    .object({ edge: eventEdgeSchema, from: updateMomentSchema, to: updateMomentSchema })
    .nullable(),
  /** The preview. Defaulted for a list this device kept from before there was one. */
  facts: z.array(updateFactSchema).default([]),
  /** Still in the trip now, so its preview can lead to it. */
  exists: z.boolean(),
});
export type UpdateItem = z.infer<typeof updateItemSchema>;

export const updateCountSchema = updateItemSchema
  .pick({ entityType: true, bookingType: true, action: true })
  .extend({ count: z.number().int().positive() });
export type UpdateCount = z.infer<typeof updateCountSchema>;

export const updateLineSchema = z.object({
  id: z.string(),
  trip: z.object({ id: idSchema, name: z.string() }),
  actor: userSchema.omit({ email: true, preferredCurrency: true, createdAt: true }),
  /** `undo` is null when this person may not undo it at all. */
  assistant: changeAssistantSchema
    .extend({ undo: assistantUndoStatusSchema.nullable() })
    .nullable(),
  /** The burst's last change. */
  at: z.string(),
  /** Every item, by kind. */
  counts: z.array(updateCountSchema),
  /** The items themselves, or none when there are more than `UPDATE_ITEMS_LISTED`. */
  items: z.array(updateItemSchema),
  /** The one day every item is on, when there is one. */
  day: z.string().nullable(),
});
export type UpdateLine = z.infer<typeof updateLineSchema>;

/** Bounds one read after a huge import. The page folds long lists itself. */
export const UPDATE_ITEMS_LISTED = 100;

export const updatesSchema = z.object({
  waiting: z.array(approvalViewSchema),
  lines: z.array(updateLineSchema),
});
export type Updates = z.infer<typeof updatesSchema>;
