import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ElicitRequestFormParams, InputResponseView } from '@modelcontextprotocol/server';
import type { ApprovalView } from '@waypoint/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { AssistantToolError, type AssistantCaller } from '../assistant-tool';
import { cleanerForTrips } from '../read/clean-text';
import { boxCopy, itemLines } from './approval-copy';
import { approvalLink } from './approval-link';
import { ApprovalsService } from './approvals.service';
import { itemsForAssistant, STATUS_WORDS } from './booking-tools.service';

const APPROVE = 'approve';
const DECLINE = 'decline';
const NO_ANSWER =
  'The person did not answer here, so nothing has changed. They can still approve it with this link.';
const NOT_SAVED =
  'The person answered, but Travelive could not save it, so nothing has changed. Tell them, and that they can try again with this link.';

/**
 * The approval box in the assistant's own chat (ADR-0245). It asks about, and answers, the same
 * waiting request as the Travelive page, and the first answer counts.
 *
 * The box is drawn by the assistant's app, so its text follows the rules of everything else an
 * assistant reads. The page shows what this one hides.
 */
@Injectable()
export class ApprovalBoxService {
  private readonly logger = new Logger(ApprovalBoxService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
  ) {}

  async question(caller: AssistantCaller, id: string): Promise<ElicitRequestFormParams> {
    const view = await this.approvals.read(caller.userId, id);
    const [clean, trip] = await Promise.all([
      cleanerForTrips(this.prisma, [view.tripId]),
      this.prisma.trip.findUniqueOrThrow({
        where: { id: view.tripId },
        select: { assistantSecretsAllowed: true },
      }),
    ]);
    const options = {
      clean: (text: string) => clean(text) ?? '-',
      showSecrets: caller.secretsAllowed && trip.assistantSecretsAllowed,
    };
    const hasBooking = view.items.some(({ bookingType }) => bookingType);
    return {
      mode: 'form',
      message: [
        `${boxCopy.ask(view.items)}\n${boxCopy.trip(options.clean(view.tripName))}`,
        ...view.items.map((item) => itemLines(item, options)),
        ...(hasBooking ? [boxCopy.outside] : []),
      ].join('\n\n'),
      requestedSchema: {
        type: 'object',
        // A choice and not a checkbox: some apps send an untouched box back as a "no".
        properties: {
          answer: {
            type: 'string',
            title: boxCopy.title,
            oneOf: [
              { const: APPROVE, title: boxCopy.yes },
              { const: DECLINE, title: boxCopy.no },
            ],
          },
        },
        required: ['answer'],
      },
    };
  }

  /** @param id came back through the assistant, so it is only ever looked up among what this
   *  connection asked for with this tool. */
  async answer(
    caller: AssistantCaller,
    tool: string,
    id: string,
    response: InputResponseView,
  ): Promise<Record<string, unknown>> {
    const own = await this.prisma.pendingApproval.findFirst({
      where: { id, tool, connectionId: caller.connectionId, userId: caller.userId },
      select: { id: true },
    });
    if (!own) throw new AssistantToolError('There is no such request. Ask again from the start.');
    try {
      return await this.result(await this.settle(caller.userId, id, response));
    } catch (err) {
      if (err instanceof NotFoundException) {
        throw new AssistantToolError('This trip is no longer available.');
      }
      // Otherwise the assistant hears only that something failed, and may say it was done.
      this.logger.error(err instanceof Error ? err.stack : String(err));
      const now = await this.approvals.read(caller.userId, id);
      return this.result(now, NOT_SAVED);
    }
  }

  private settle(userId: string, id: string, response: InputResponseView): Promise<ApprovalView> {
    if (response.kind === 'elicit') {
      const { action, content } = response;
      if (action === 'accept' && content?.answer === APPROVE) {
        return this.approvals.approve(userId, id, 'assistant');
      }
      if (action === 'decline' || (action === 'accept' && content?.answer === DECLINE)) {
        return this.approvals.decline(userId, id, 'assistant');
      }
    }
    // Closed, timed out or unreadable is not a no: the link still works.
    return this.approvals.read(userId, id);
  }

  private async result(
    view: ApprovalView,
    whenPending = NO_ANSWER,
  ): Promise<Record<string, unknown>> {
    const clean = await cleanerForTrips(this.prisma, [view.tripId]);
    const { status } = view;
    return {
      trip: { id: view.tripId, name: clean(view.tripName) },
      status,
      message: status === 'pending' ? whenPending : STATUS_WORDS[status],
      ...(status === 'pending' && { link: approvalLink(view.id), expiresAt: view.expiresAt }),
      ...((status === 'approved' || status === 'not_saved') && {
        items: itemsForAssistant(view.items, clean),
      }),
    };
  }
}
