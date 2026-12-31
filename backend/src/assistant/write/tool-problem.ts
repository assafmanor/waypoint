import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import { ERROR_CODE } from '@waypoint/shared';
import { z } from 'zod';

const logger = new Logger('AssistantWrite');

/** Something the assistant should tell the person or put right. Its text reaches the
 *  assistant, so it never holds trip data. */
export class ToolProblem extends Error {
  constructor(
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const BOOKING_PROBLEM =
  'This is a booking or a fixed event, so this tool cannot change it. Use the booking tools if you have them. Otherwise the person can change it in Travelive.';

const BY_CODE: Record<string, string> = {
  [ERROR_CODE.HARD_EVENT_REQUIRES_CONFIRM]: BOOKING_PROBLEM,
  [ERROR_CODE.ASSISTANT_APPROVAL_REQUIRED]: BOOKING_PROBLEM,
  [ERROR_CODE.ASSISTANT_UNDO_UNAVAILABLE]:
    'Something in that change was edited since, so nothing was undone. The person can edit it by hand.',
  [ERROR_CODE.ASSISTANT_NOT_ALLOWED]: 'Assistants are not allowed to do this.',
};

/** An error as words for the assistant. The original message never passes through: the hard
 *  event error carries the whole booking, confirmation code included. */
export function problemOf(err: unknown): Record<string, unknown> {
  if (err instanceof ToolProblem) return { problem: err.message, ...err.extra };
  if (err instanceof z.ZodError) {
    return { problem: `Not valid: ${err.issues.map((issue) => issue.message).join('; ')}.` };
  }
  if (err instanceof NotFoundException) return { problem: 'There is no such item in this trip.' };
  if (err instanceof HttpException) {
    const code = (err.getResponse() as { error?: { code?: string } }).error?.code;
    if (code && BY_CODE[code]) return { problem: BY_CODE[code] };
    if (err.getStatus() < 500) return { problem: 'Travelive did not accept these details.' };
  }
  logger.error(err instanceof Error ? err.stack : String(err));
  return { problem: 'Something went wrong in Travelive and this was not saved.' };
}
