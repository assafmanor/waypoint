import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ERROR_CODE, type AiJobName, type ErrorCode } from '@waypoint/shared';
import { PrismaService } from '../prisma/prisma.service';
import { monthIsSpent, usedToday } from './ai-allowance';
import { answerSchema, type AiJob } from './ai-job';
import { AI_JOBS, aiJobsOn, type JobAnswer, type JobInput } from './ai-jobs';
import { ProviderError, UnusableAnswer, type AiUsage } from './ai-provider';

/** Longer than the slowest answer measured (16 seconds), with room for a retry. */
const DEADLINE_MS = 60_000;

const refusal = (status: HttpStatus, code: ErrorCode, message: string) =>
  new HttpException({ error: { code, message } }, status);

/**
 * The one door to an AI provider (ADR-0247). It holds the switch, both limits, the check of
 * the answer and the cost record, so a feature brings only its job.
 *
 * Nothing that was sent or answered is stored or logged, here or by a caller.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(private readonly prisma: PrismaService) {}

  async run<N extends AiJobName>(
    userId: string,
    name: N,
    input: JobInput<N>,
  ): Promise<JobAnswer<N>> {
    const job = AI_JOBS[name] as unknown as AiJob<JobInput<N>, JobAnswer<N>>;
    const { model } = job;
    const now = new Date();
    if (!aiJobsOn(userId).includes(name)) throw this.unavailable(name, 'switched off');
    if (await monthIsSpent(this.prisma, now)) {
      throw this.unavailable(name, 'the monthly limit is used up');
    }

    // Recorded before it is counted: of two calls racing for the last place, neither can slip
    // past the limit.
    const { id } = await this.prisma.aiUse.create({
      data: { userId, job: name, model: model.name },
    });
    if ((await usedToday(this.prisma, userId, name, now)) > job.perDay) {
      await this.prisma.aiUse.delete({ where: { id } });
      throw refusal(HttpStatus.TOO_MANY_REQUESTS, ERROR_CODE.AI_DAILY_LIMIT, 'Used up for today');
    }

    const finish = (outcome: 'answered' | 'unusable' | 'failed', usage?: AiUsage) =>
      this.prisma.aiUse.update({
        where: { id },
        data: {
          outcome,
          finishedAt: new Date(),
          ...(usage && {
            inputTokens: usage.input,
            outputTokens: usage.output,
            // Dollars per million tokens are micro-dollars per token.
            costMicroUsd: Math.ceil(
              usage.input * model.price.input + usage.output * model.price.output,
            ),
          }),
        },
      });

    try {
      const { json, usage } = await model.provider(process.env[model.keyName]!).ask(
        model.name,
        {
          ...job.ask(input),
          schema: answerSchema(job.answer),
          maxOutputTokens: job.maxOutputTokens,
        },
        AbortSignal.timeout(DEADLINE_MS),
      );
      const answer = job.answer.safeParse(json);
      if (!answer.success) throw new UnusableAnswer('not in the format asked for', usage);
      await finish('answered', usage);
      return answer.data;
    } catch (err) {
      if (err instanceof UnusableAnswer) {
        await finish('unusable', err.usage);
        this.logger.warn(`${name}: unusable answer (${err.message})`);
        throw refusal(HttpStatus.UNPROCESSABLE_ENTITY, ERROR_CODE.AI_UNREADABLE, 'Not readable');
      }
      await finish('failed');
      throw this.unavailable(name, err instanceof ProviderError ? err.message : nameOf(err));
    }
  }

  private unavailable(name: AiJobName, why: string): HttpException {
    this.logger.warn(`${name}: unavailable (${why})`);
    return refusal(HttpStatus.SERVICE_UNAVAILABLE, ERROR_CODE.AI_UNAVAILABLE, 'Not available now');
  }
}

/** The kind of error and never its message, which may hold what was sent. */
const nameOf = (err: unknown) => (err instanceof Error ? err.name : 'unknown error');
