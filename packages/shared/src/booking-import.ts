// A confirmation read into bookings (ADR-0247). The server proposes and saves nothing; the
// client shows the proposal, and the person adds it through the ordinary booking writes.
import { z } from 'zod';
import { bookingTypeSchema } from './entities';
import { dateOnlySchema, placeResultSchema, timezoneSchema } from './schemas';

/** What the reading service is sent. HEIC is not in it: no two providers agree on it, so the
 *  client turns one into a JPEG first. */
export const BOOKING_IMPORT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type BookingImportMimeType = (typeof BOOKING_IMPORT_MIME_TYPES)[number];

/** A long email is about 10,000 characters. More than this is not one confirmation. */
export const MAX_BOOKING_IMPORT_TEXT_LENGTH = 60_000;

/** Given in one go, such as a ticket for each traveller. Each is read on its own. */
export const MAX_BOOKING_IMPORT_FILES = 8;

/** How long the provider may keep a confirmation, which the screen says before one is chosen.
 *  It follows the provider of the `bookingImport` job (`backend/src/ai/ai-jobs.ts`). */
export const BOOKING_IMPORT_KEPT_DAYS = 55;

/** The body beside the files. One of the two is sent. */
export const bookingImportInputSchema = z.object({
  text: z.string().trim().min(1).max(MAX_BOOKING_IMPORT_TEXT_LENGTH).optional(),
});
export type BookingImportInput = z.infer<typeof bookingImportInputSchema>;

/** One of `placeId` and `found`, or neither when no single place was clear. */
export const proposedPlaceSchema = z.object({
  /** As the confirmation calls it. */
  name: z.string(),
  /** Already in the trip. */
  placeId: z.string().optional(),
  /** On the map but not in the trip. Saving it costs no further lookup. */
  found: placeResultSchema.extend({ timezone: timezoneSchema.optional() }).optional(),
});
export type ProposedPlace = z.infer<typeof proposedPlaceSchema>;

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Dates and times are the ones written in the confirmation, local to each place. An absent
 *  field was not in it. */
export const proposedBookingSchema = z.object({
  type: bookingTypeSchema,
  title: z.string().optional(),
  provider: z.string().optional(),
  flightNumber: z.string().optional(),
  confirmationCode: z.string().optional(),
  place: proposedPlaceSchema.optional(),
  from: proposedPlaceSchema.optional(),
  to: proposedPlaceSchema.optional(),
  startDate: dateOnlySchema.optional(),
  startTime: clock.optional(),
  endDate: dateOnlySchema.optional(),
  endTime: clock.optional(),
  /** The booking of the trip that this one already is. */
  existingBookingId: z.string().optional(),
  /** Which of `documents` it was read from, by position. */
  documents: z.array(z.number().int().nonnegative()),
});
export type ProposedBooking = z.infer<typeof proposedBookingSchema>;

export const bookingImportKindSchema = z.enum(['booking', 'not-a-booking', 'cancellation']);

/** One of the files, in the order they were sent, or the text. */
export const readDocumentSchema = z.object({
  /** `unread` when the service failed on this one and not on the others. */
  kind: bookingImportKindSchema.or(z.literal('unread')),
  /** The one person it names, to tell apart the tickets of a group. */
  traveller: z.string().optional(),
});
export type ReadDocument = z.infer<typeof readDocumentSchema>;

export const bookingImportSchema = z.object({
  kind: bookingImportKindSchema,
  documents: z.array(readDocumentSchema),
  bookings: z.array(proposedBookingSchema),
});
export type BookingImport = z.infer<typeof bookingImportSchema>;
