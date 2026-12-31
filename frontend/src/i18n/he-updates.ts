// How a change reads on the updates page (ADR-0245). Verbs agree with OUR noun (תוכנית, הזמנה)
// and never with the person or the item's own name, whose gender the app does not know.
import type { BookingType, EntityType, UpdateAction, UpdateField } from '@waypoint/shared';
import { t } from './he';

interface Noun {
  one: string;
  many: string;
  feminine: boolean;
}
const noun = (one: string, many: string, feminine: boolean): Noun => ({ one, many, feminine });

const ITEM = noun('פריט', 'פריטים', false);
const NOUNS: Record<EntityType, Noun> = {
  event: noun('תוכנית', 'תוכניות', true),
  booking: noun('הזמנה', 'הזמנות', true),
  document: noun('מסמך', 'מסמכים', false),
  maybeItem: noun('רעיון', 'רעיונות', false),
  place: noun('מקום', 'מקומות', false),
  trip: noun('הטיול', 'טיולים', false),
  membership: noun('נוסע', 'נוסעים', false),
  note: noun('פתק', 'פתקים', false),
  task: noun('משימה', 'משימות', true),
  documentAttachment: ITEM,
  travelModeOverride: ITEM,
};
const BOOKING_NOUNS: Record<BookingType, Noun> = {
  flight: noun('טיסה', 'טיסות', true),
  hotel: noun('מלון', 'מלונות', false),
  restaurant: noun('מסעדה', 'מסעדות', true),
  train: noun('רכבת', 'רכבות', true),
  transit: noun('נסיעה', 'נסיעות', true),
  car: noun('השכרת רכב', 'השכרות רכב', true),
  activity: noun('פעילות', 'פעילויות', true),
  other: noun('הזמנה אחרת', 'הזמנות אחרות', true),
};

/** Masculine, feminine, plural. */
const VERBS: Record<UpdateAction, readonly [string, string, string]> = {
  added: ['נוסף', 'נוספה', 'נוספו'],
  removed: ['נמחק', 'נמחקה', 'נמחקו'],
  cancelled: ['בוטל', 'בוטלה', 'בוטלו'],
  skipped: ['ירד מהתוכנית', 'ירדה מהתוכנית', 'ירדו מהתוכנית'],
  done: ['בוצע', 'בוצעה', 'בוצעו'],
  moved: ['זז', 'זזה', 'זזו'],
  changed: ['עודכן', 'עודכנה', 'עודכנו'],
  joined: ['הצטרף', 'הצטרפה', 'הצטרפו'],
  left: ['עזב', 'עזבה', 'עזבו'],
};

const verb = (action: UpdateAction, { feminine }: Noun, count: number) =>
  VERBS[action][count > 1 ? 2 : feminine ? 1 : 0];
const counted = ({ one, many, feminine }: Noun, count: number) =>
  count > 1 ? `${count} ${many}` : `${one} ${feminine ? 'אחת' : 'אחד'}`;

const FIELD_LABELS: Record<UpdateField, string> = {
  name: 'שם',
  start: 'התחלה',
  end: 'סיום',
  day: 'יום',
  due: 'עד מתי',
  assignee: 'מי אחראי',
  about: 'קשור אל',
  place: 'מקום',
  from: 'מאיפה',
  to: 'לאן',
  provider: 'חברה',
  flightNumber: 'מספר',
  gate: 'שער',
  destination: 'יעד',
  firstDay: 'תחילת הטיול',
  lastDay: 'סוף הטיול',
  confirmationCode: 'קוד אישור',
  text: 'תוכן',
  other: 'פרטים נוספים',
};

export const updateWords = {
  /** A booking's own word for a field, where the forms already have one. */
  field: (field: UpdateField, booking: BookingType | null): string => {
    const form = t.index.sheet;
    if (booking === 'hotel' && field === 'start') return t.glance.transition.checkIn;
    if (booking === 'hotel' && field === 'end') return t.glance.transition.checkOut;
    if (booking && field === 'provider') return form.providerLabel[booking];
    if (booking && field === 'flightNumber')
      return form.numberLabel[booking] || FIELD_LABELS[field];
    if (booking && field === 'gate') return form.gateLabel[booking] || FIELD_LABELS[field];
    return FIELD_LABELS[field];
  },
  /** `נוספה משימה`, the preview's line above the details. */
  happened: (action: UpdateAction, type: EntityType) =>
    `${verb(action, NOUNS[type], 1)} ${NOUNS[type].one}`,
  /** The value was taken off. */
  taken: 'הוסר',
  alsoChanged: (labels: string) => `עודכן גם: ${labels}`,
  movedNote: (to: string) => `עבר ל${to}`,
  edgeNote: (edge: string, to: string) => `${edge} עבר ל${to}`,
  /** `נוספה משימה: לקנות כרטיס רכבת`. */
  one: (action: UpdateAction, type: EntityType, title: string) =>
    `${verb(action, NOUNS[type], 1)} ${NOUNS[type].one}${title && `: ${title}`}`,
  /** `נוספו 20 הזמנות`. */
  many: (action: UpdateAction, type: EntityType, count: number) =>
    `${verb(action, NOUNS[type], count)} ${counted(NOUNS[type], count)}`,
  /** `9 תוכניות נוספו`, one part of a mixed line. */
  part: (action: UpdateAction, type: EntityType, count: number) =>
    `${counted(NOUNS[type], count)} ${verb(action, NOUNS[type], count)}`,
  /** `4 טיסות נוספו`, in the opened detail. */
  detail: (action: UpdateAction, type: EntityType, booking: BookingType | null, count: number) => {
    const word = booking ? BOOKING_NOUNS[booking] : NOUNS[type];
    return `${counted(word, count)} ${verb(action, word, count)}`;
  },
  more: 'ועוד',
  nothingNamed: 'שינוי קטן בטיול',
  tripChanged: 'פרטי הטיול עודכנו',
  joined: 'הצטרפות לטיול',
  left: 'עזיבת הטיול',
  removedMember: (name: string) => `הסרה מהטיול: ${name}`,
  movedTo: (title: string, to: string) => `${title} עבר ל${to}`,
  edgeMovedTo: (title: string, edge: string, to: string) => `${title}: ${edge} עבר ל${to}`,
  end: 'הסיום',
  checkIn: 'הצ׳ק-אין',
  checkOut: 'הצ׳ק-אאוט',
  /** Before a clock. A maqaf, so the letter does not stick to a digit. */
  atClock: (clock: string) => `־${clock}`,
  dayAt: (day: string, clock: string) => `${day} ב־${clock}`,
  onDay: (text: string, day: string) => `${text} ל${day}`,
  dayOf: (day: string, text: string) => `${day}: ${text}`,
} as const;
