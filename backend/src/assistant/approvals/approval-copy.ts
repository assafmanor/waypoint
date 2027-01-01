// The words of the approval box. It is drawn by the assistant's app, so like a notification
// (`notify-copy.ts`) its Hebrew has to be finished here. The page has its own words in
// `frontend/src/i18n/he-assistant.ts`; change a word in both.
import {
  isoToTimeInput,
  todayInTz,
  type ApprovalField,
  type ApprovalItem,
  type BookingType,
  type EventCategory,
} from '@waypoint/shared';

/** What stands where a value may not reach the assistant, whose app draws this box. */
const HIDDEN = 'מוסתר מהעוזר';

export const TYPE: Record<BookingType, string> = {
  flight: 'טיסה',
  hotel: 'לינה',
  restaurant: 'מסעדה',
  train: 'רכבת',
  transit: 'נסיעה',
  car: 'השכרת רכב',
  activity: 'פעילות',
  other: 'אחר',
};
export const EDGES: Partial<Record<BookingType, [string, string]>> = {
  flight: ['המראה', 'נחיתה'],
  hotel: ['צ׳ק-אין', 'צ׳ק-אאוט'],
  train: ['יציאה', 'הגעה'],
  transit: ['יציאה', 'הגעה'],
  car: ['איסוף הרכב', 'החזרת הרכב'],
};
const FIELD: Record<string, string> = {
  title: 'שם',
  type: 'סוג הזמנה',
  kind: 'סוג אירוע',
  date: 'תאריך',
  endDate: 'עד תאריך',
  startsAt: 'התחלה',
  endsAt: 'סיום',
  startWindowEnd: 'התחלה עד',
  endWindowStart: 'סיום החל מ',
  placeId: 'מקום',
  fromPlaceId: 'מוצא',
  toPlaceId: 'יעד',
  provider: 'ספק',
  flightNumber: 'מספר',
  gate: 'שער',
  confirmationCode: 'קוד אישור',
  room: 'חדר',
  wifi: 'WiFi',
  body: 'תוכן',
  url: 'קישור',
  dueAt: 'תאריך יעד',
  category: 'קטגוריה',
  status: 'מצב',
  important: 'חשוב',
  assignee: 'באחריות',
  host: 'שייך ל',
};
const CATEGORY: Record<EventCategory, string> = {
  transport: 'תחבורה',
  food: 'אוכל',
  lodging: 'לינה',
  sightseeing: 'אתרים',
  nature: 'טבע',
  activity: 'פעילות',
  shopping: 'קניות',
  services: 'מעשי',
  other: 'כללי',
};
const WORDS: Record<string, Record<string, string>> = {
  category: CATEGORY,
  status: { planned: 'מתוכנן', open: 'פתוח', done: 'בוצע', skipped: 'דילגנו' },
  important: { yes: 'כן' },
  assignee: { me: 'אני' },
};
const ACTION: Record<string, string> = { create: 'חדש', delete: 'יימחק' };

export const boxCopy = {
  title: 'התשובה שלכם',
  yes: 'לאשר',
  no: 'לא לשנות',
  ask: (items: ApprovalItem[]): string => {
    if (items.length > 1) return `לאשר ${items.length} שינויים?`;
    if (items[0].action === 'create') return 'להוסיף לטיול?';
    return items[0].action === 'delete' ? 'למחוק מהטיול?' : 'לאשר את השינוי?';
  },
  trip: (name: string) => `טיול: ${name}`,
  // Travelive never talks to the hotel, and approving here can read as if it does.
  outside: 'זה משנה רק את מה שכתוב ב-Travelive, לא את ההזמנה אצל הספק.',
};

interface BoxOptions {
  /** Takes codes and the like out of what people typed. */
  clean: (text: string) => string;
  showSecrets: boolean;
}

export function itemLines(item: ApprovalItem, { clean, showSecrets }: BoxOptions): string {
  // A document's name stays between the person and Travelive.
  const isLink = item.entityType === 'documentAttachment';
  const title = isLink ? 'קישור למסמך' : clean(item.title);
  const tag = ACTION[item.action];

  const value = (field: ApprovalField, raw: string | null, side: 'before' | 'after') => {
    if (raw === null || raw === '') return '-';
    // A new one came from the assistant, so showing it back tells it nothing.
    if (SECRET_FIELDS.has(field.field)) return side === 'after' || showSecrets ? raw : HIDDEN;
    if (field.field === 'type') return TYPE[raw as BookingType] ?? raw;
    if (WORDS[field.field]?.[raw]) return WORDS[field.field][raw];
    if (field.field === 'kind') return raw === 'hard' ? 'קשיח' : 'גמיש';
    const zone = END_FIELDS.has(field.field) ? item.endZone : item.startZone;
    if (field.format === 'instant') return dayAndClock(raw, zone);
    return field.format === 'date' ? dayWords(raw) : clean(raw);
  };
  const lines = item.fields.map((field) => {
    const before = value(field, field.before, 'before');
    const after = value(field, field.after, 'after');
    const name = labelOf(item, field.field);
    if (item.action === 'create') return `${name}: ${after}`;
    if (item.action === 'delete') return `${name}: ${before}`;
    return `${name}: ${after} (עכשיו ${before})`;
  });
  return [tag ? `${title} · ${tag}` : title, ...lines].join('\n');
}

const SECRET_FIELDS = new Set(['confirmationCode', 'room', 'wifi']);
const END_FIELDS = new Set(['endsAt', 'endWindowStart']);

function labelOf({ bookingType }: ApprovalItem, field: string): string {
  const edges = bookingType && EDGES[bookingType];
  if (edges && field === 'startsAt') return edges[0];
  if (edges && field === 'endsAt') return edges[1];
  return FIELD[field] ?? 'פרט נוסף';
}

const dayWords = (day: string): string => {
  const [year, month, date] = day.split('-').map(Number);
  return `${date}.${month}.${year}`;
};

/** `6.4.2027, 15:00`, on the clock of that place. */
export const dayAndClock = (iso: string, timeZone: string): string =>
  `${dayWords(todayInTz(timeZone, new Date(iso)))}, ${isoToTimeInput(iso, timeZone)}`;
