// What Travelive's own AI jobs allow (ADR-0247). Not about people's assistants (ADR-0245).
import { z } from 'zod';

/** What one person may still ask of an AI job today. */
export const aiAllowanceSchema = z.object({
  leftToday: z.number().int().nonnegative(),
  resetsAt: z.iso.datetime(),
});
export type AiAllowance = z.infer<typeof aiAllowanceSchema>;

/** The AI jobs that are on for this person, by name. An absent one is off. */
export const aiAllowancesSchema = z.object({
  bookingImport: aiAllowanceSchema.optional(),
});
export type AiAllowances = z.infer<typeof aiAllowancesSchema>;
export type AiJobName = keyof AiAllowances;
