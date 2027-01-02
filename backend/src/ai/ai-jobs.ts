import type { AiJobName } from '@waypoint/shared';
import { readConfirmation } from '../booking-import/read-confirmation';
import { AI_JOBS_ON } from '../common/env';
import type { AiJob } from './ai-job';

/** Every AI job in Travelive (ADR-0247). A new one is a row here and a field in
 *  `aiAllowancesSchema`. */
export const AI_JOBS = {
  bookingImport: readConfirmation,
} satisfies Record<AiJobName, AiJob<never, unknown>>;

export type AiJobs = typeof AI_JOBS;
export type JobInput<N extends AiJobName> = Parameters<AiJobs[N]['ask']>[0];
export type JobAnswer<N extends AiJobName> = AiJobs[N] extends AiJob<never, infer A> ? A : never;

/** The jobs that are switched on and have a key, read per call. */
export function aiJobsOn(): AiJobName[] {
  const named = new Set((process.env[AI_JOBS_ON] ?? '').split(',').map((name) => name.trim()));
  return (Object.keys(AI_JOBS) as AiJobName[]).filter(
    (name) => named.has(name) && Boolean(process.env[AI_JOBS[name].model.keyName]),
  );
}
