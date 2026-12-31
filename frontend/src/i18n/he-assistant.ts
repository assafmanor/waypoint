// Hebrew copy for assistant access (ADR-0245), kept out of `he.ts` so that the threads building
// these screens side by side do not all edit one file. Same register rules: see the top of
// `he.ts`. "עוזר AI" is the person's own assistant; the app never speaks as one.
import { autoIsolate, type BookingType } from '@waypoint/shared';

export const assistantCopy = {
  comingSoon: {
    title: 'בקרוב',
    body: 'המסך הזה עוד לא מוכן',
  },
  connect: { title: 'חיבור עוזר AI' },
  connected: { title: 'עוזרים מחוברים' },
  permission: { title: 'אישור חיבור' },
  /** A change to a booking, waiting for the person's yes. */
  approval: {
    title: 'אישור שינוי',
    ask: {
      create: 'להוסיף לטיול?',
      update: 'לאשר את השינוי?',
      delete: 'למחוק מהטיול?',
      many: (n: number) => `לאשר ${n} שינויים?`,
    },
    yes: {
      create: 'אישור ההוספה',
      update: 'אישור השינוי',
      delete: 'אישור המחיקה',
      many: 'אישור כל השינויים',
    },
    no: { create: 'לא להוסיף', update: 'לא לשנות', delete: 'לא למחוק', many: 'לא לשנות' },
    before: 'עכשיו',
    after: 'אחרי האישור',
    added: 'חדש',
    deleted: 'יימחק',
    wasDeleted: 'נמחק',
    requested: (assistant: string, when: string) => `ביקשתם דרך ${autoIsolate(assistant)} ${when}.`,
    until: (when: string) => `אפשר לאשר עד ${when}.`,
    dayAt: (day: string, time: string) => `${day} ב-${time}`,
    // Travelive never talks to the hotel, and approving here can read as if it does.
    outside: {
      create: 'זה רק מוסיף את הפרטים לטיול. Travelive לא מזמין בשבילכם.',
      update: (who: string) => `השינוי מתעדכן רק ב-Travelive. ${who} צריך לעדכן בנפרד.`,
      delete: (who: string) => `המחיקה היא רק ב-Travelive. לביטול ההזמנה פונים ${who}.`,
    },
    supplier: {
      flight: 'את חברת התעופה',
      hotel: 'את מקום הלינה',
      restaurant: 'את המסעדה',
      train: 'את חברת הרכבות',
      transit: 'את המפעילה',
      car: 'את חברת ההשכרה',
      activity: 'את המפעיל',
      other: 'את הספק',
    } satisfies Record<BookingType, string>,
    supplierTo: {
      flight: 'לחברת התעופה',
      hotel: 'למקום הלינה',
      restaurant: 'למסעדה',
      train: 'לחברת הרכבות',
      transit: 'למפעילה',
      car: 'לחברת ההשכרה',
      activity: 'למפעיל',
      other: 'לספק',
    } satisfies Record<BookingType, string>,
    fields: {
      title: 'שם',
      type: 'סוג הזמנה',
      kind: 'סוג אירוע',
      category: 'קטגוריה',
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
      body: 'תוכן',
      url: 'קישור',
      notes: 'הערות',
      dueAt: 'תאריך יעד',
    },
    otherField: 'פרט נוסף',
    values: {
      kind: { hard: 'קשיח', soft: 'גמיש' },
      type: {
        flight: 'טיסה',
        hotel: 'לינה',
        restaurant: 'מסעדה',
        train: 'רכבת',
        transit: 'נסיעה',
        car: 'השכרת רכב',
        activity: 'פעילות',
        other: 'אחר',
      } satisfies Record<BookingType, string>,
    },
    // The trip may already be changed here, so this never says it is not.
    failed: 'לא קיבלנו תשובה. אפשר לנסות שוב, השינוי לא יקרה פעמיים.',
    offlineAsk: 'אין רשת. אפשר לענות כשהחיבור יחזור.',
    loadFailed: 'לא הצלחנו לטעון את הבקשה',
    loadFailedBody: 'הבקשה ממשיכה לחכות. נסו שוב.',
    approved: { now: 'השינוי אושר', before: 'כבר אישרתם את זה' },
    approvedBody: (when: string) => `אושר ${when}. כל הקבוצה רואה את זה בטיול.`,
    approvedList: 'מה אושר',
    declined: 'בחרתם לא לשנות',
    declinedBody: 'שום דבר לא השתנה בטיול. אם התחרטתם, אפשר לבקש שוב מהעוזר.',
    expired: 'הבקשה פגה',
    expiredBody: 'בקשה מחכה לאישור 24 שעות. שום דבר לא השתנה בטיול. אפשר לבקש שוב מהעוזר.',
    stale: 'זה השתנה בינתיים',
    staleBody: 'לכן אי אפשר לאשר את הבקשה הזאת. אפשר לבקש שוב מהעוזר, עם הפרטים העדכניים.',
    staleBefore: 'כשביקשתם',
    staleNow: 'עכשיו',
    staleAfter: 'מה שביקשתם',
    staleDeleted: 'נמחק מהטיול',
    staleBy: (who: string) => `השינוי האחרון: ${who}`,
    changedBy: (who: string | null, ago: string) => (who ? `${autoIsolate(who)}, ${ago}` : ago),
    cancelled: 'הבקשה כבר לא פעילה',
    cancelledBody: 'העוזר שביקש אותה נותק, או שמנהל הטיול כיבה עוזרים. שום דבר לא השתנה.',
    // Says nothing about whose it is or whether it exists.
    gone: 'הקישור לא מתאים לחשבון הזה',
    goneBody: 'אפשר לפתוח אותו רק מהחשבון שביקש את השינוי.',
    signedInAs: 'נכנסתם עם',
    switchAccount: 'החלפת חשבון',
    offline: 'צריך רשת כדי לאשר',
    offlineBody: 'הבקשה ממשיכה לחכות. נטען אותה כשהחיבור יחזור.',
    toTrip: 'לטיול',
    toBooking: 'להזמנה',
    toDay: (day: string) => `ל${day}`,
  },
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
    title: 'עדכונים',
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
    waitingBy: 'ביקשתם דרך',
    waitingUntil: (when: string) => `אפשר לאשר עד ${when}`,
    check: 'לבדיקה',
    checkLabel: (what: string) => `לבדיקה: ${what}`,
    through: 'דרך',
    week: 'שינויים של כל הקבוצה מהשבוע האחרון. אפשר לבטל בקשה שלמה של עוזר AI. שינוי ידני עורכים בפריט עצמו.',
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
