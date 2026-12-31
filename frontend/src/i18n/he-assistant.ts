// Hebrew copy for assistant access (ADR-0245), kept out of `he.ts` so that the threads building
// these screens side by side do not all edit one file. Same register rules: see the top of
// `he.ts`. "עוזר AI" is the person's own assistant; the app never speaks as one.
import type { EntityType } from '@waypoint/shared';

export const assistantCopy = {
  comingSoon: {
    title: 'בקרוב',
    body: 'המסך הזה עוד לא מוכן',
  },
  connect: { title: 'חיבור עוזר AI' },
  connected: { title: 'עוזרים מחוברים' },
  permission: { title: 'אישור חיבור' },
  approval: { title: 'אישור שינוי' },
  /** The trip's one door to assistants: the header button and the sheet it opens. */
  sheet: {
    open: 'לקחת את הטיול לעוזר ה-AI שלכם',
    title: 'הטיול בעוזר ה-AI שלכם',
    // The first line answers the wrong guess: there is no assistant inside Travelive.
    lead: 'שואלים בעוזר שכבר יש לכם',
    where: 'ב-ChatGPT, ב-Claude, ב-Gemini או בכל עוזר אחר. השיחה עצמה לא קורית כאן, אלא שם.',
  },
  /** The updates page and the bell that opens it. */
  updates: {
    title: 'עדכונים מכל הטיולים',
    bell: (waiting: number, hasNew: boolean) =>
      waiting === 1
        ? 'עדכונים, בקשה אחת מחכה לאישור שלכם'
        : waiting > 1
          ? `עדכונים, ${waiting} בקשות מחכות לאישור שלכם`
          : hasNew
            ? 'עדכונים, יש חדשים'
            : 'עדכונים',
    waiting: 'מחכה לאישור שלכם',
    waitingHint: 'עד האישור שום דבר לא משתנה בטיול.',
    waitingTo: { create: 'הוספה', update: 'שינוי', delete: 'מחיקה' },
    waitingBy: 'ביקשתם דרך',
    waitingUntil: (when: string) => `אפשר לאשר עד ${when}`,
    check: 'לבדיקה',
    checkLabel: (what: string) => `לבדיקה: ${what}`,
    through: 'דרך',
    more: (n: number) => `עוד ${n}`,
    moreLabel: (n: number, trip: string) => `עוד ${n} עדכונים: ${trip}`,
    was: 'לפני:',
    goTo: {
      event: 'מעבר לתוכנית',
      booking: 'מעבר להזמנה',
      document: 'מעבר למסמך',
      maybeItem: 'מעבר לרעיון',
      task: 'מעבר למשימה',
    } as Partial<Record<EntityType, string>>,
    gone: 'כבר לא בטיול',
    week: 'השבוע האחרון בכל הטיולים שלכם. אפשר לבטל בקשה שלמה של עוזר AI. שינוי ידני עורכים בפריט עצמו.',
    offline: 'אין רשת. אלה העדכונים האחרונים שנשמרו. לאשר ולבטל אפשר כשהחיבור יחזור.',
    emptyTitle: 'אין עדכונים',
    emptyBody: 'כשמישהו מהקבוצה ישנה משהו בטיול, בעצמו או דרך עוזר AI, זה יופיע כאן.',
    failedTitle: 'העדכונים לא נטענו',
    failedBody: 'כדאי לבדוק את החיבור ולנסות שוב.',
    retry: 'ניסיון נוסף',
    undo: 'ביטול',
    undoLabel: (what: string) => `ביטול: ${what}`,
    undone: 'בוטל',
    changedSince: 'נערך מאז, אי אפשר לבטל',
    undoneToast: 'הבקשה בוטלה',
    undoChangedToast: 'משהו בבקשה נערך מאז, ולכן לא בוטל כלום',
    undoFailedToast: 'הביטול לא הצליח. אפשר לנסות שוב.',
    confirm: {
      title: 'לבטל שינוי בהזמנה?',
      back: (title: string, from: string, to: string) => `${title}: יחזור מ־${from} ל־${to}.`,
      whole: 'כל מה שהשתנה בבקשה הזאת יחזור למה שהיה לפניה.',
      outside: 'מול מי שהזמנתם אצלו צריך לעדכן בנפרד.',
      ok: 'החזרה למה שהיה',
      cancel: 'השארה כמו שזה',
    },
  },
  /** The label on an item an assistant changed last. */
  mark: {
    label: (assistant: string) => `השינוי האחרון נעשה דרך ${assistant}`,
    last: 'השינוי האחרון:',
  },
  copyTrip: {
    title: 'העתקת הטיול',
    hint: 'מעתיקים, מדביקים בכל עוזר AI ושואלים. שינויים שם לא חוזרים לכאן.',
    preview: 'מה יועתק',
    // The free-text half of the promise is the filter's, and the filter cannot catch
    // everything, so the reader is asked to look.
    excluded: 'בלי קודי אישור, סיסמאות, דרכונים או מסמכים.',
    check: 'כתבתם קוד בתוך שם של אירוע? כדאי להעיף מבט לפני ששולחים.',
    copy: 'העתקת הטיול ל-AI',
    copied: 'הטיול הועתק · אפשר להדביק בעוזר',
    failed: 'ההעתקה לא הצליחה. אפשר לסמן את הטקסט ולהעתיק.',
  },
  /** The words of the copied text itself. */
  tripText: {
    dates: (from: string, to: string) => `${from} עד ${to}`,
    localTimes: 'כל שעה היא לפי השעון המקומי',
    until: (from: string, to: string) => `${from} עד ${to}`,
    nextDay: 'למחרת',
    // Said in words: a model reads `א ← ב` in either direction.
    route: (from: string, to: string) => `מ-${from} אל ${to}`,
    booking: 'הזמנה',
    fixed: 'קבוע',
    // An event whose whole title was a code.
    unnamed: 'תוכנית',
    skipped: 'דילגנו',
    unscheduled: 'הזמנות בלי תאריך',
    ideas: 'רעיונות',
    emptyDay: 'אין תוכניות',
  },
} as const;
