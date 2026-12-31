// The shapes the assistant screens and the server agree on (ADR-0245). What an assistant
// itself reads is defined beside each tool, never here: these are for our own app only.
import { z } from 'zod';
import {
  assistantPermissionSchema,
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

/** The approval page: old and new values from our own data, never the assistant's words. */
export const approvalViewSchema = z.object({
  id: idSchema,
  assistantName: z.string(),
  tripId: idSchema,
  tripName: z.string(),
  status: approvalStatusSchema,
  expiresAt: z.string(),
  items: z.array(
    z.object({
      entityType: entityTypeSchema,
      entityId: idSchema,
      action: changeActionSchema,
      title: z.string(),
      fields: z.array(
        z.object({
          field: z.string(),
          before: z.string().nullable(),
          after: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type ApprovalView = z.infer<typeof approvalViewSchema>;

/** Can this request be undone now? `needs_confirm`: it touches a booking or a hard event, so
 *  ask first. `changed`: something in it was edited since, or cannot be restored. */
export const assistantUndoStatusSchema = z.enum(['ready', 'needs_confirm', 'changed', 'undone']);
export type AssistantUndoStatus = z.infer<typeof assistantUndoStatusSchema>;
