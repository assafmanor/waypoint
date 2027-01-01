// The shapes the assistant screens and the server agree on (ADR-0245). What an assistant
// itself reads is defined beside each tool, never here: these are for our own app only.
import { z } from 'zod';
import {
  assistantPermissionSchema,
  bookingTypeSchema,
  changeActionSchema,
  entityTypeSchema,
  idSchema,
  type AssistantAccess,
  type AssistantPermission,
} from './entities';

const ACCESS_ORDER = ['off', 'read', 'plans', 'bookings'] as const satisfies AssistantAccess[];

/** Does the deployment switch reach this permission? A cap only: the connection must hold
 *  the permission too. */
export function accessAllows(access: AssistantAccess, permission: AssistantPermission): boolean {
  return ACCESS_ORDER.indexOf(access) >= ACCESS_ORDER.indexOf(permission);
}

/** A row in "connected assistants". */
export const assistantConnectionSchema = z.object({
  id: idSchema,
  name: z.string(),
  domain: z.string().nullable(),
  permissions: z.array(assistantPermissionSchema),
  allTrips: z.boolean(),
  tripIds: z.array(idSchema),
  secretsAllowed: z.boolean(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  /** Requests still waiting for the person's yes, which disconnecting cancels. */
  waiting: z.number().int().nonnegative(),
});
export type AssistantConnection = z.infer<typeof assistantConnectionSchema>;

/** What the permission page shows before the person answers. */
export const assistantPermissionRequestSchema = z.object({
  id: idSchema,
  name: z.string(),
  domain: z.string().nullable(),
  permissions: z.array(assistantPermissionSchema),
});
export type AssistantPermissionRequest = z.infer<typeof assistantPermissionRequestSchema>;

/** The person's yes on the permission page. */
export const grantAssistantSchema = z.object({
  permissions: z.array(assistantPermissionSchema).min(1),
  allTrips: z.boolean(),
  tripIds: z.array(idSchema),
  secretsAllowed: z.boolean(),
  /** Sent by a page that told the person the assistant sees document names. An older copy of the
   *  page promised it never would, and leaves this out. */
  documentNamesAllowed: z.boolean().default(false),
});
export type GrantAssistantInput = z.infer<typeof grantAssistantSchema>;

/** Where the browser goes after an answer, to hand it to the assistant. */
export const assistantRedirectSchema = z.object({ redirectUrl: z.string() });
export type AssistantRedirect = z.infer<typeof assistantRedirectSchema>;

/** The only pages Google sign-in may return to. They are opened from outside the app, where the
 *  installed app can catch Google's answer in a window that never saw the page. */
export const SIGN_IN_RETURN_PATTERN = /^\/assistant\/(permission|approve)\/[\w-]{1,64}$/;

export const approvalStatusSchema = z.enum(['pending', 'approved', 'declined', 'expired', 'stale']);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

/** What the page can be told. The last three are worked out and never stored. `cancelled`: the
 *  assistant was disconnected, or a trip admin turned assistants off, while the request waited.
 *  `saving` and `not_saved` stand in for `approved` while a large edit is being saved, and when
 *  some or all of it was not. */
export const approvalViewStatusSchema = z.enum([
  ...approvalStatusSchema.options,
  'cancelled',
  'saving',
  'not_saved',
]);
export type ApprovalViewStatus = z.infer<typeof approvalViewStatusSchema>;

/** How to read a value: `instant` is an ISO time shown in the item's zone, `date` is
 *  `YYYY-MM-DD`, `text` is already words (a place by its name, never an id). */
export const approvalValueFormatSchema = z.enum(['text', 'instant', 'date']);

export const approvalFieldSchema = z.object({
  /** The entity's own field name. An open string, so an app older than the server still shows
   *  a field it has no word for instead of hiding part of what is being approved. */
  field: z.string(),
  format: approvalValueFormatSchema.default('text'),
  before: z.string().nullable(),
  after: z.string().nullable(),
  /** The value in the trip today. Sent only when the request is `stale`. */
  now: z.string().nullable().optional(),
});
export type ApprovalField = z.infer<typeof approvalFieldSchema>;

/** One thing the person knows by name. A booking and the event it owns are one item. */
export const approvalItemSchema = z.object({
  entityType: entityTypeSchema,
  entityId: idSchema,
  action: changeActionSchema,
  title: z.string(),
  /** Set for a booking: it decides the words for its two times (check-in, take-off). */
  bookingType: bookingTypeSchema.optional(),
  hard: z.boolean().default(false),
  /** The zones its start and end are read in, which differ on a flight. */
  startZone: z.string(),
  endZone: z.string(),
  /** Every field the request changes, none left out. */
  fields: z.array(approvalFieldSchema),
  /** Sent only when the request is `not_saved`: did this item make it into the trip? */
  saved: z.boolean().optional(),
  /** Sent only when the request is `stale` and this is an item that moved on. */
  changedSince: z
    .object({ by: z.string().nullable(), at: z.string(), deleted: z.boolean() })
    .optional(),
});
export type ApprovalItem = z.infer<typeof approvalItemSchema>;

/** The approval page: old and new values from our own data, never the assistant's words. */
export const approvalViewSchema = z.object({
  id: idSchema,
  assistantName: z.string(),
  tripId: idSchema,
  tripName: z.string(),
  status: approvalViewStatusSchema,
  requestedAt: z.string(),
  expiresAt: z.string(),
  answeredAt: z.string().nullable(),
  items: z.array(approvalItemSchema).min(1),
});
export type ApprovalView = z.infer<typeof approvalViewSchema>;

/** Can this request be undone now? `needs_confirm`: it touches a booking or a hard event, so
 *  ask first. `changed`: something in it was edited since, or cannot be restored. */
export const assistantUndoStatusSchema = z.enum(['ready', 'needs_confirm', 'changed', 'undone']);
export type AssistantUndoStatus = z.infer<typeof assistantUndoStatusSchema>;
