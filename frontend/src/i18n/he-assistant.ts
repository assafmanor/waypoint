// Hebrew copy for assistant access (ADR-0245), kept out of `he.ts` so that the threads building
// these screens side by side do not all edit one file. Same register rules: see the top of
// `he.ts`. "עוזר AI" is the person's own assistant; the app never speaks as one.
import { autoIsolate } from '@waypoint/shared';

export const assistantCopy = {
  comingSoon: {
    title: 'בקרוב',
    body: 'המסך הזה עוד לא מוכן',
  },
  connect: {
    title: 'חיבור העוזר שלכם',
    leadRead: 'אפשר לשאול על הטיולים מתוך עוזר ה-AI שכבר יש לכם.',
    leadPlans: 'אפשר לשאול על הטיולים ולעדכן אותם מתוך עוזר ה-AI שכבר יש לכם.',
    address: 'הכתובת לחיבור',
    copy: 'העתקת הכתובת',
    copied: 'הכתובת הועתקה · עכשיו מדביקים בעוזר',
    copyFailed: 'ההעתקה לא הצליחה. אפשר לסמן את הטקסט ולהעתיק.',
    steps: [
      { text: 'מעתיקים את הכתובת' },
      {
        text: 'מדביקים אותה בהגדרות החיבורים של העוזר',
        hint: 'בדרך כלל זה נקרא שם Connectors, Apps או MCP.',
      },
      { text: 'נכנסים עם Google ובוחרים מה מותר לו' },
    ],
    limits: 'לא כל עוזר או מסלול מאפשר להוסיף כתובת. בלי חיבור, אפשר להעתיק את הטיול ולהדביק.',
  },
  /** Shown once something is connected: what to try first. */
  examples: {
    title: (names: string[]) =>
      names.length === 1 ? `${autoIsolate(names[0])} מחובר` : 'העוזרים מחוברים',
    hint: 'מעתיקים משפט ומדביקים בשיחה עם העוזר',
    copy: (sentence: string) => `העתקה: ${sentence}`,
    copied: 'המשפט הועתק · אפשר להדביק בעוזר',
    // Every one is a question, so all of them work from the first setting of the switch.
    sentences: [
      'מה התוכנית למחר?',
      'יש לי שעתיים פנויות מחר. מה מהרעיונות שלנו מתאים?',
      'מה עוד חסר לנו לפני הטיול?',
      'מה השתנה בתוכנית מאתמול?',
    ],
  },
  connected: {
    title: 'העוזרים שלי',
    section: 'עוזרי AI',
    listTitle: 'מחוברים לטיולים שלכם',
    count: (n: number) => (n === 0 ? 'אין מחוברים' : n === 1 ? 'אחד מחובר' : `${n} מחוברים`),
    rowHint: 'עוזרים כמו Claude ו-ChatGPT שמחוברים לטיולים שלכם.',
    none: 'העוזר שלי',
    another: 'עוזר נוסף',
    connect: 'חיבור',
    // No web address means a program on the person's own computer or phone.
    noDomain: 'אפליקציה במכשיר שלכם',
    used: (ago: string) => `שימוש אחרון ${ago}`,
    unused: 'עוד לא בשימוש',
    reads: 'קריאה',
    plans: 'עריכה',
    bookings: 'בקשת שינויים בהזמנות',
    allTrips: 'כל הטיולים',
    onlyTrips: (names: string) => `רק ${names}`,
    tripCount: (n: number) => (n === 1 ? 'טיול אחד' : `${n} טיולים`),
    secrets: 'יכול לראות קודי אישור וסיסמאות WiFi',
    hint: 'ניתוק עוצר את הגישה מיד. מה שהעוזר כבר הוסיף נשאר בטיול.',
    hintNone: 'אפשר לשאול על הטיולים מתוך Claude, ChatGPT או כל עוזר אחר שמקבל כתובת חיבור.',
    offline: 'אין רשת. אפשר לחבר ולנתק עוזרים כשהחיבור יחזור.',
    failed: 'לא הצלחנו לטעון את רשימת העוזרים.',
    disconnect: 'ניתוק',
    disconnectLabel: (name: string) => `ניתוק ${name}`,
    confirmTitle: (name: string) => `לנתק את ${autoIsolate(name)}?`,
    confirmBody:
      'הגישה לטיולים שלכם תיעצר מיד. מה שכבר נוסף יישאר, וחיבור מחדש דורש כניסה עם Google.',
    disconnected: 'העוזר נותק',
    disconnectFailed: 'הניתוק לא הצליח, והעוזר עדיין מחובר. נסו שוב.',
  },
  trip: {
    title: 'עוזרי AI',
    allowed: 'גישה לעוזרים בטיול הזה',
    secrets: 'קודי אישור וסיסמאות WiFi',
    on: 'מותרת',
    off: 'כבויה',
    secretsOn: 'גלויים',
    secretsOff: 'מוסתרים',
    blocked: 'אף עוזר של אף אחד מהקבוצה לא רואה את הטיול.',
    peer: 'רק מנהל יכול לשנות את זה.',
    sharing: 'מי שמחבר עוזר משתף את תוכנית הטיול עם החברה שמפעילה אותו.',
    secretsHintOn:
      'כל אחד עדיין בוחר בעצמו אם העוזר שלו רואה קודים. דרכונים ומסמכים אף פעם לא נגישים.',
    secretsHintOff: 'קודים וסיסמאות מוסתרים מכל העוזרים, גם אצל מי שהרשה לעוזר שלו לראות אותם.',
  },
  permission: {
    title: 'אישור חיבור',
    heading: 'מה מותר לעוזר?',
    asks: 'רוצה להתחבר לטיולים שלכם',
    checkName: 'העוזר בחר את השם בעצמו. המשיכו רק אם הכתובת מוכרת ואתם התחלתם את החיבור.',
    checkLocal: 'כל אפליקציה יכולה לבחור כל שם. המשיכו רק אם התחלתם את החיבור ממש עכשיו.',
    account: 'החשבון ב-Travelive:',
    read: { label: 'לקרוא את הטיולים שלי', hint: 'תוכנית, מקומות, משימות ופתקים' },
    plans: { label: 'להוסיף ולערוך תוכניות', hint: 'נשמר מיד, ואפשר לבטל' },
    bookings: { label: 'לבקש שינויים בהזמנות', hint: 'כל שינוי מחכה לאישור שלכם' },
    secrets: {
      label: 'לראות קודי אישור וסיסמאות WiFi',
      hint: 'רק בטיולים שהמנהל שלהם אישר את זה',
    },
    trips: 'אילו טיולים',
    allTrips: 'כל הטיולים',
    chosenTrips: 'רק חלק',
    allTripsHint: 'גם טיולים שתצטרפו אליהם בהמשך.',
    tripBlocked: 'המנהל כיבה גישה לעוזרים',
    never: 'דרכונים ומסמכים אף פעם לא נגישים לעוזר.',
    sharing: 'מה שהעוזר קורא מגיע לחברה שמפעילה אותו, גם מה שכתבו אחרים בקבוצה.',
    allow: 'חיבור',
    cancel: 'ביטול',
    needPermission: 'בחרו לפחות דבר אחד שמותר לעוזר.',
    needTrip: 'בחרו לפחות טיול אחד.',
    failed: 'משהו השתבש והעוזר לא חובר. נסו שוב.',
    loadFailed: 'לא הצלחנו לטעון את הבקשה',
    loadFailedBody: 'בדקו את החיבור לרשת ונסו שוב.',
    gone: 'הבקשה כבר לא זמינה',
    goneBody: 'אפשר להתחיל את החיבור מחדש מתוך העוזר.',
    allowed: 'אישרתם את החיבור',
    declined: 'החיבור בוטל',
    returning: 'חוזרים לעוזר. אם לא קרה כלום, אפשר ללחוץ כאן.',
    returnAction: 'חזרה לעוזר',
    returnUnknown: 'אפשר לחזור עכשיו לעוזר.',
  },
  approval: { title: 'אישור שינוי' },
  /** The trip's one door to assistants: the header button and the sheet it opens. */
  sheet: {
    open: 'לקחת את הטיול לעוזר ה-AI שלכם',
    title: 'הטיול בעוזר ה-AI שלכם',
    // The first line answers the wrong guess: there is no assistant inside Travelive.
    lead: 'שואלים בעוזר שכבר יש לכם',
    where: 'ב-ChatGPT, ב-Claude, ב-Gemini או בכל עוזר אחר. השיחה עצמה לא קורית כאן, אלא שם.',
  },
  /** The sheet's section above copying. */
  connectTrip: {
    title: 'חיבור קבוע',
    hintRead: 'העוזר קורא את הטיול ישירות, תמיד בגרסה העדכנית.',
    hintPlans: 'העוזר קורא את הטיול ישירות, ואפשר גם לבקש ממנו לעדכן.',
    action: 'חיבור העוזר שלי',
    manage: 'ניהול העוזרים המחוברים',
    blocked: 'המנהל כיבה גישה לעוזרים בטיול הזה.',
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
