// Copy for assistant access (ADR-0245), apart from `he.ts` so its threads do not collide there.
export const assistantCopy = {
  copyTrip: {
    section: 'עוזר AI',
    open: 'העתקת הטיול ל-AI',
    openHint: 'מדביקים בכל עוזר AI ושואלים על הטיול · שינויים לא חוזרים ל-Travelive',
    title: 'העתקת הטיול ל-AI',
    preview: 'מה יועתק',
    // The free-text half of the promise is the filter's, and the filter cannot catch
    // everything, so the reader is asked to look.
    excluded: 'בלי קודי אישור, סיסמאות, דרכונים או מסמכים.',
    check: 'כתבתם קוד בתוך שם של אירוע? כדאי להעיף מבט לפני ששולחים.',
    copy: 'העתקה',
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
