// Copy for assistant access (ADR-0245), apart from `he.ts` so its threads do not collide there.
export const assistantCopy = {
  /** The trip's one door to assistants: the header button and the sheet it opens. */
  sheet: {
    open: 'לקחת את הטיול לעוזר ה-AI שלכם',
    title: 'הטיול בעוזר ה-AI שלכם',
    // The first line answers the wrong guess: there is no assistant inside Travelive.
    lead: 'שואלים בעוזר שכבר יש לכם',
    where: 'ב-ChatGPT, ב-Claude, ב-Gemini או בכל עוזר אחר. השיחה עצמה לא קורית כאן, אלא שם.',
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
