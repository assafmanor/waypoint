import type { AiJobName } from '@waypoint/shared';
import { readConfirmation } from '../booking-import/read-confirmation';
import { AI_JOBS_ON, AI_ONLY_FOR } from '../common/env';
import type { AiJob } from './ai-job';

/** Every AI job in Travelive (ADR-0247). A new one is a row here and a field in
 *  `aiAllowancesSchema`. */
export const AI_JOBS = {
  bookingImport: readConfirmation,
} satisfies Record<AiJobName, AiJob<never, unknown>>;

export type AiJobs = typeof AI_JOBS;
export type JobInput<N extends AiJobName> = Parameters<AiJobs[N]['ask']>[0];
export type JobAnswer<N extends AiJobName> = AiJobs[N] extends AiJob<never, infer A> ? A : never;

const listed = (variable: string): Set<string> =>
  new Set(
    (process.env[variable] ?? '')
      .split(',')
      .map((one) => one.trim())
      .filter(Boolean),
  );

/** The jobs that are switched on for this person and have a key, read per call. */
export function aiJobsOn(userId: string): AiJobName[] {
  const only = listed(AI_ONLY_FOR);
  if (only.size > 0 && !only.has(userId)) return [];
  const named = listed(AI_JOBS_ON);
  return (Object.keys(AI_JOBS) as AiJobName[]).filter(
    (name) => named.has(name) && Boolean(process.env[AI_JOBS[name].model.keyName]),
  );
}
