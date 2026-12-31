import { eventCategorySchema } from '@waypoint/shared';
import { z } from 'zod';

// What several tools ask for in the same words.

export const MAX_ITEMS = 30;

/** In the tools' own text and not only in the server's instructions, which an assistant may
 *  never show its model. */
export const ASK_FIRST =
  'Only what the person asked for. If they did not name each item themselves, as in "plan my week" or "improve the trip", show them the full list first and call this only after their yes.';

export const tripInput = z
  .string()
  .max(200)
  .optional()
  .describe(
    "The trip's id or name. Leave out for the trip happening now, or the only upcoming one.",
  );
export const idInput = z.string().min(1).max(100);
export const titleInput = z.string().trim().min(1).max(200);
export const longTextInput = z.string().trim().min(1).max(5000);
/** Stricter than the app's own date schema, which lets 31 February through. */
export const dateInput = z.iso.date().describe('YYYY-MM-DD');
export const timeInput = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'times are HH:MM')
  .describe('HH:MM, 24-hour, on the clock at that place. Never convert between time zones.');
export const categoryInput = eventCategorySchema;
/** A link is shown to the whole group, so only a web address. */
export const urlInput = z.url({ protocol: /^https?$/ }).max(2000);
