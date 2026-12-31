import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  ASSISTANT_LIMIT_PER_DAY,
  ASSISTANT_LIMIT_PER_MIN,
  DEFAULT_ASSISTANT_LIMIT_PER_DAY,
  DEFAULT_ASSISTANT_LIMIT_PER_MIN,
  envInt,
} from '../common/env';
import { DAY_TTL_MS, MINUTE_TTL_MS } from '../places/places-throttler.guard';
import type { AssistantRequest } from './assistant-auth.guard';

/**
 * Limits assistant requests per PERSON (ADR-0245): hosted assistants call from shared
 * addresses, so a limit per IP would make strangers use up each other's. Runs after
 * `AssistantAuthGuard`, which says who it is. One person's assistants share one limit.
 */
@Injectable()
export class AssistantThrottlerGuard extends ThrottlerGuard {
  async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    this.throttlers = [
      {
        name: 'assistant-minute',
        ttl: MINUTE_TTL_MS,
        limit: () => envInt(ASSISTANT_LIMIT_PER_MIN, DEFAULT_ASSISTANT_LIMIT_PER_MIN),
      },
      {
        name: 'assistant-day',
        ttl: DAY_TTL_MS,
        limit: () => envInt(ASSISTANT_LIMIT_PER_DAY, DEFAULT_ASSISTANT_LIMIT_PER_DAY),
      },
    ];
  }

  protected async getTracker(req: AssistantRequest): Promise<string> {
    return req.assistantConnection.userId;
  }
}
