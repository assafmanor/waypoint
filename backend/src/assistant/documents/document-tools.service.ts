import { Injectable } from '@nestjs/common';
import {
  DOCUMENT_TYPE,
  MAX_DRAFT_TITLE_LENGTH,
  withoutBidiControls,
  type DocumentDraft,
  type DocumentType,
} from '@waypoint/shared';
import { z } from 'zod';
import { tripToday } from '../../common/trip-day.util';
import { documentsUrl, documentUploadUrl } from '../../notifications/notify-copy';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AssistantToolError,
  defineTool,
  type AssistantCaller,
  type AssistantTool,
  type AssistantToolSource,
} from '../assistant-tool';
import { ADD_DOCUMENT_CARD, DOCUMENTS_CARD } from '../cards/document-cards';
import { appUrl } from '../oauth/oauth-metadata';
import { aboutTrip, NO_CHANGES, SHOWN, trip } from '../read/about-trip';
import type { TripView } from '../read/trip-view';

type Json = Record<string, unknown>;

/** The only kinds an assistant hears of. `other` is not one: that is what an upload with no kind
 *  chosen becomes, and it may well be a passport. */
const NAMED_TYPES: DocumentType[] = [
  DOCUMENT_TYPE.TICKET,
  DOCUMENT_TYPE.RESERVATION,
  DOCUMENT_TYPE.INSURANCE,
];

// Always said, so that it never tells whether there is one.
const NOT_LISTED =
  'Passports, visas, licences, health papers and documents without a kind are never listed here, whether or not the trip has any. The person can see them in Travelive.';
const NAMES_OFF =
  'This connection was made before assistants could learn document names. The person can open their documents in Travelive. To let you find them by name, they disconnect you in Travelive and connect again.';

const addInput = z.object({
  trip,
  type: z
    .enum(Object.values(DOCUMENT_TYPE) as [DocumentType, ...DocumentType[]])
    .optional()
    .describe('Leave it out when you are not sure.'),
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_DRAFT_TITLE_LENGTH)
    .optional()
    .describe('A short name in the trip’s language. No codes or document numbers.'),
  bookingId: z.string().max(200).optional().describe('The booking it belongs to, if there is one.'),
  eventId: z
    .string()
    .max(200)
    .optional()
    .describe('The plan it belongs to, when that plan has no booking.'),
});

/**
 * Documents through an assistant (ADR-0245): it finds one by name and prepares a new one, and the
 * file itself is opened and added in Travelive.
 */
@Injectable()
export class DocumentToolsService implements AssistantToolSource {
  constructor(private readonly prisma: PrismaService) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: 'list_documents',
        title: 'List documents',
        description: `The names of the trip’s tickets, reservations and insurance documents, and what each belongs to. Never what is inside a file. Use it to find which document the person means, then show_documents to open it. ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({ trip }),
        run: (caller, input) =>
          aboutTrip(this.prisma, caller, input.trip, (view) => this.list(caller, view)),
      }),
      defineTool({
        name: 'show_documents',
        title: 'Show documents',
        description: `Gives the person a button that opens a document in Travelive, such as "show me the hotel voucher". Name one with documentId, or leave it out for all of them. For a passport, a visa or any other document that list_documents does not have, leave it out too: the button opens all their documents. ${SHOWN} ${NO_CHANGES}`,
        permission: 'read',
        input: z.object({
          trip,
          documentId: z.string().max(200).optional().describe('From list_documents.'),
        }),
        card: DOCUMENTS_CARD,
        run: (caller, input) =>
          aboutTrip(this.prisma, caller, input.trip, (view) =>
            this.list(caller, view, input.documentId),
          ),
      }),
      defineTool({
        name: 'add_document',
        title: 'Add a document',
        description:
          'Prepares a new document, such as a ticket, a voucher or insurance, and gives the person a button that opens Travelive’s upload form already filled in. They choose the file there, also when it is attached to this chat: you cannot send it. Nothing is saved until they do, so do not say that the document was added. Call it once for each document.',
        // What it becomes once a file can come with the call. Until then it changes nothing.
        permission: 'plans',
        readOnly: true,
        input: addInput,
        card: ADD_DOCUMENT_CARD,
        run: (caller, input) =>
          aboutTrip(this.prisma, caller, input.trip, (view) => {
            const draft = draftFor(view, input);
            return this.askForFile(view, draft);
          }),
      }),
    ];
  }

  private async list(caller: AssistantCaller, view: TripView, documentId?: string): Promise<Json> {
    const all = appUrl(documentsUrl(view.trip.id));
    if (!caller.documentNamesAllowed) {
      return { documents: [], note: NAMES_OFF, openInTravelive: all };
    }
    // Filtered in the query, so that nothing about the others is even loaded.
    const rows = await this.prisma.document.findMany({
      where: { tripId: view.trip.id, type: { in: NAMED_TYPES }, id: documentId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        type: true,
        title: true,
        attachments: { select: { bookingId: true, eventId: true } },
      },
    });
    if (documentId && rows.length === 0) {
      throw new AssistantToolError(
        'There is no such document in list_documents. Leave documentId out to open all documents in Travelive.',
      );
    }
    const documents = rows.map((row) => ({
      id: row.id,
      name: view.clean(row.title),
      type: row.type,
      for: [...new Set(row.attachments.map((host) => hostTitle(view, host)))].filter(Boolean),
      openInTravelive: appUrl(documentsUrl(view.trip.id, row.id)),
    }));
    return {
      documents,
      note: NOT_LISTED,
      openInTravelive: documentId ? documents[0].openInTravelive : all,
    };
  }

  /** The one way a file gets in today. Another way, such as a file the assistant's app sends along,
   *  takes the same draft and calls `DocumentsService.create` instead. */
  private askForFile(view: TripView, draft: DocumentDraft): Json {
    return {
      saved: false,
      waitingFor: 'The person chooses the file in Travelive.',
      document: { name: draft.title, type: draft.type, for: hostTitle(view, draft) },
      openInTravelive: appUrl(documentUploadUrl(view.trip.id, draft)),
    };
  }
}

/** Everything about a new document except its file, checked against the trip. */
function draftFor(view: TripView, input: z.output<typeof addInput>): DocumentDraft {
  if (view.trip.endDate < tripToday(view.trip.timezone, new Date())) {
    throw new AssistantToolError(
      'This trip is over. Its documents can be opened, and no new ones added.',
    );
  }
  if (input.bookingId && input.eventId) {
    throw new AssistantToolError('Give a bookingId or an eventId, not both.');
  }
  const event = input.eventId && view.events.find(({ id }) => id === input.eventId);
  const bookingId = input.bookingId ?? (event ? event.bookingId : undefined);
  const booking = bookingId && view.bookings.find(({ id }) => id === bookingId);
  if ((input.eventId && !event) || (input.bookingId && !booking)) {
    throw new AssistantToolError('The trip has no such booking or plan.');
  }
  return {
    type: input.type,
    title: input.name && (withoutBidiControls(input.name).trim() || undefined),
    bookingId: booking ? booking.id : undefined,
    eventId: !booking && event ? event.id : undefined,
  };
}

function hostTitle(
  view: TripView,
  { bookingId, eventId }: { bookingId?: string | null; eventId?: string | null },
): string | undefined {
  const host = bookingId
    ? view.bookings.find(({ id }) => id === bookingId)
    : view.events.find(({ id }) => id === eventId);
  return view.clean(host?.title);
}
