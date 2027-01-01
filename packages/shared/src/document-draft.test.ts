import { describe, expect, it } from 'vitest';
import { documentDraftParams, readDocumentDraft, type DocumentDraft } from './document-draft';

const through = (draft: DocumentDraft) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(documentDraftParams(draft)))
    if (value) query.set(key, value);
  return readDocumentDraft(new URLSearchParams(query.toString()));
};

describe('a document draft in an address', () => {
  it('comes out as it went in', () => {
    const draft = { type: 'ticket' as const, title: 'כרטיסים & more', bookingId: 'b1' };
    expect(through(draft)).toEqual(draft);
    expect(through({ eventId: 'e1' })).toEqual({ eventId: 'e1' });
    expect(through({})).toEqual({});
  });

  it('opens the form without a field that makes no sense', () => {
    const params = new URLSearchParams({
      upload: '1',
      docType: 'weapon',
      docName: 'x'.repeat(999),
    });
    expect(readDocumentDraft(params)).toEqual({});
  });

  it('is nothing in any other address', () => {
    expect(readDocumentDraft(new URLSearchParams({ docName: 'x' }))).toBeUndefined();
  });

  it('belongs to one thing', () => {
    expect(through({ bookingId: 'b1', eventId: 'e1' })).toEqual({ bookingId: 'b1' });
  });
});
