import { DOCUMENT_TYPE } from '@waypoint/shared';
import { cardPage } from './card-page';

/** As the app itself names them (`t.docs.type`). */
const TYPE = {
  [DOCUMENT_TYPE.PASSPORT]: 'דרכון',
  [DOCUMENT_TYPE.VISA]: 'ויזה',
  [DOCUMENT_TYPE.LICENSE]: 'רישיון',
  [DOCUMENT_TYPE.TICKET]: 'כרטיס',
  [DOCUMENT_TYPE.RESERVATION]: 'הזמנה',
  [DOCUMENT_TYPE.INSURANCE]: 'ביטוח',
  [DOCUMENT_TYPE.HEALTH]: 'בריאות',
  [DOCUMENT_TYPE.OTHER]: 'אחר',
};

const css = `
li { grid-template-columns: 1fr; }
`;

export const DOCUMENTS_CARD = cardPage({
  name: 'documents_card',
  version: 1,
  title: 'The trip’s documents',
  seen: 'The person sees these documents as a card, with a button that opens them in Travelive. Do not list them again.',
  words: {
    sub: 'מסמכים',
    types: TYPE,
    empty: 'המסמכים נפתחים ב-Travelive',
    private: 'דרכונים ומסמכים אישיים מופיעים רק ב-Travelive',
    more: 'ויש עוד מסמכים',
    failed: 'לא הצלחנו להציג את המסמכים',
    open: 'פתיחה ב-Travelive',
  },
  css,
  script: `
  function card(answer) {
    if (!Array.isArray(answer.documents)) return undefined;
    const { documents } = answer;
    const row = ({ name, type, for: hosts }) => {
      const li = item('', name || words.types[type], [name && words.types[type], ...hosts]);
      li.firstChild.remove();
      return li;
    };
    return {
      title: words.sub,
      sub: answer.trip.name,
      rows: documents.map(row),
      notes: [documents.length > 1 && words.private],
    };
  }
`,
});

export const ADD_DOCUMENT_CARD = cardPage({
  name: 'add_document_card',
  version: 1,
  title: 'A document to add',
  seen: 'The person sees this as a card, with a button that opens the upload form in Travelive. Nothing is saved yet. Say in one sentence that they choose the file there.',
  words: {
    sub: 'הוספת מסמך',
    types: TYPE,
    unnamed: 'מסמך חדש',
    attachTo: 'יצורף אל ',
    empty: '',
    more: '',
    failed: 'לא הצלחנו להכין את המסמך',
    open: 'בחירת הקובץ ב-Travelive',
  },
  css,
  script: `
  function card(answer) {
    const { document: made } = answer;
    if (!made) return undefined;
    const type = words.types[made.type];
    const li = item('', made.name || type || words.unnamed, [
      made.name && type,
      made.for && words.attachTo + made.for,
    ]);
    li.firstChild.remove();
    return { title: words.sub, sub: answer.trip.name, rows: [li] };
  }
`,
});
