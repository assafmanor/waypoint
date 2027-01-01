// A document before its file: what it is called and what it belongs to. An assistant hands one over
// in the address of the upload form, and the person adds the file there (ADR-0245). Both ends are
// here so that the address is written and read by one rule.
import { z } from 'zod';
import { documentTypeSchema, idSchema, type DocumentType } from './entities';

export const MAX_DRAFT_TITLE_LENGTH = 120;

export interface DocumentDraft {
  type?: DocumentType;
  title?: string;
  /** At most one of the two, as on the attachment itself (ADR-0173). */
  bookingId?: string;
  eventId?: string;
}

const PARAM = {
  OPEN: 'upload',
  TYPE: 'docType',
  TITLE: 'docName',
  BOOKING: 'forBooking',
  EVENT: 'forEvent',
} as const;
export const DOCUMENT_DRAFT_PARAMS: readonly string[] = Object.values(PARAM);

export const documentDraftParams = (draft: DocumentDraft): Record<string, string | undefined> => ({
  [PARAM.OPEN]: '1',
  [PARAM.TYPE]: draft.type,
  [PARAM.TITLE]: draft.title,
  [PARAM.BOOKING]: draft.bookingId,
  [PARAM.EVENT]: draft.bookingId ? undefined : draft.eventId,
});

/** Anyone can write such an address, so a field that makes no sense is dropped and the form opens
 *  without it. It only ever fills the form in: the person still picks the file and saves. */
export function readDocumentDraft(params: {
  get(name: string): string | null;
}): DocumentDraft | undefined {
  if (!params.get(PARAM.OPEN)) return undefined;
  const read = <T>(schema: z.ZodType<T>, name: string): T | undefined =>
    schema.safeParse(params.get(name)).data;
  const bookingId = read(idSchema, PARAM.BOOKING);
  return {
    type: read(documentTypeSchema, PARAM.TYPE),
    title: read(z.string().trim().min(1).max(MAX_DRAFT_TITLE_LENGTH), PARAM.TITLE),
    bookingId,
    eventId: bookingId ? undefined : read(idSchema, PARAM.EVENT),
  };
}
