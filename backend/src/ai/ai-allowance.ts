import type { AiAllowances, AiJobName } from '@waypoint/shared';
import { AI_MONTHLY_LIMIT_USD, DEFAULT_AI_MONTHLY_LIMIT_USD, envInt } from '../common/env';
import type { PrismaService } from '../prisma/prisma.service';
import { AI_JOBS, aiJobsOn } from './ai-jobs';

const startOfDay = (now: Date, daysAhead = 0) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysAhead));

/** Calls that count towards the person's day. One that failed on the provider's side is not
 *  held against them. */
export const usedToday = (prisma: PrismaService, userId: string, job: AiJobName, now: Date) =>
  prisma.aiUse.count({
    where: {
      userId,
      job,
      createdAt: { gte: startOfDay(now) },
      outcome: { not: 'failed' },
    },
  });

/** Whether this month's calls have used up what all jobs together may cost. */
export async function monthIsSpent(prisma: PrismaService, now: Date): Promise<boolean> {
  const { _sum } = await prisma.aiUse.aggregate({
    _sum: { costMicroUsd: true },
    where: { createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth())) } },
  });
  const limit = envInt(AI_MONTHLY_LIMIT_USD, DEFAULT_AI_MONTHLY_LIMIT_USD);
  return (_sum.costMicroUsd ?? 0) >= limit * 1_000_000;
}

/** What `GET /me` tells the client, so that a job's control is offered only where it works. */
export async function aiAllowances(
  prisma: PrismaService,
  userId: string,
  now = new Date(),
): Promise<AiAllowances> {
  const on = aiJobsOn(userId);
  if (on.length === 0 || (await monthIsSpent(prisma, now))) return {};
  const entries = await Promise.all(
    on.map(async (job) => {
      const left = AI_JOBS[job].perDay - (await usedToday(prisma, userId, job, now));
      const resetsAt = startOfDay(now, 1).toISOString();
      return [job, { leftToday: Math.max(0, left), resetsAt }] as const;
    }),
  );
  return Object.fromEntries(entries);
}
