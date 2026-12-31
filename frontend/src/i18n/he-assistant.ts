// Hebrew copy for assistant access (ADR-0245), kept out of `he.ts` so that the threads building
// these screens side by side do not all edit one file. Same register rules: see the top of
// `he.ts`. "עוזר AI" is the person's own assistant; the app never speaks as one.
import { autoIsolate, type EntityType } from '@waypoint/shared';

export const assistantCopy = {
  comingSoon: {
    title: 'בקרוב',
    body: 'המסך הזה עוד לא מוכן',
  },
  connect: {
    title: 'חיבור העוזר שלכם',
    which: 'איזה עוזר מחברים?',
    firstTrip: 'אחרי החיבור תוכלו לבקש ממנו לפתוח את הטיול הראשון.',
    other: 'אחר',
    copyStep: 'מעתיקים את הכתובת',
    copy: 'העתקת הכתובת',
    copiedButton: 'הכתובת הועתקה',
    copied: 'הכתובת הועתקה · עכשיו מדביקים בעוזר',
    copyFailed: 'ההעתקה לא הצליחה. אפשר לסמן את הטקסט ולהעתיק.',
    pasteStep: (name: string) => `מדביקים ב-${name}`,
    pasteStepOther: 'מדביקים בהגדרות העוזר',
    open: (name: string) => `פתיחת ${name}`,
    // The English names are the ones on the assistants' own buttons, checked 2026-12-31.
    where: {
      claude: 'לוחצים על Add custom connector, מדביקים ומאשרים.',
      chatgpt: 'לוחצים על + ואז Add custom MCP server, מדביקים ומאשרים.',
      gemini: 'נכנסים ל-Settings ואז Connected Apps, מדביקים ומאשרים.',
      other: 'מחפשים שם Connectors, Apps או MCP, מדביקים ומאשרים.',
    },
    limit: {
      claude: null,
      chatgpt: 'רק מהדפדפן, ולא בכל מסלול של ChatGPT.',
      gemini: 'רק מהדפדפן, וכרגע רק בארה״ב.',
      other: 'לא כל עוזר מאפשר את זה.',
    },
    fallback: 'לא מסתדר? אפשר גם להעתיק את הטיול ולהדביק בשיחה.',
  },
  /** Shown once something is connected: what to try first. */
  examples: {
    title: (names: string[]) =>
      names.length === 1 ? `${autoIsolate(names[0])} מחובר` : 'העוזרים מחוברים',
    hint: 'אפשר להתחיל מאחת השאלות. לחיצה מעתיקה, ומדביקים בעוזר.',
    // For someone with no trip yet: the questions above would have nothing to answer about.
    firstTripHint: 'אפשר להתחיל מהמשפט הזה. לחיצה מעתיקה, ומדביקים בעוזר.',
    firstTrip: 'בואו נתכנן טיול חדש. תשאלו אותי לאן ומתי, ואז תפתחו אותו ב-Travelive.',
    another: 'חיבור עוזר נוסף',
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
    plans: 'עריכה ופתיחת טיולים',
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
    asks: (name: string) => `${autoIsolate(name)} רוצה להתחבר לטיולים שלכם`,
    heading: 'מה מותר לעוזר?',
    checkName: 'העוזר בחר את השם בעצמו. המשיכו רק אם הכתובת מוכרת ואתם התחלתם את החיבור.',
    checkLocal: 'כל אפליקציה יכולה לבחור כל שם. המשיכו רק אם התחלתם את החיבור ממש עכשיו.',
    account: 'החשבון ב-Travelive:',
    read: { label: 'לקרוא את הטיולים שלי', hint: 'תוכנית, מקומות, משימות ופתקים' },
    plans: { label: 'לפתוח טיולים ולערוך תוכניות', hint: 'נשמר מיד, ואפשר לבטל שינויים' },
    bookings: { label: 'לבקש שינויים בהזמנות', hint: 'כל שינוי מחכה לאישור שלכם' },
    secrets: {
      label: 'לראות קודי אישור וסיסמאות WiFi',
      hint: 'רק בטיולים שהמנהל שלהם אישר את זה',
    },
    scope: 'טיולים וקודים',
    withoutSecrets: 'בלי קודי אישור',
    withSecrets: 'כולל קודי אישור',
    noTrips: 'עוד לא נבחר טיול',
    trips: 'אילו טיולים',
    allTrips: 'כל הטיולים',
    chosenTrips: 'רק חלק',
    allTripsHint: 'גם טיולים שתצטרפו אליהם בהמשך.',
    noTripsHint: 'אין לכם עדיין טיולים. החיבור יחול על כל טיול שיהיה לכם.',
    tripBlocked: 'המנהל כיבה גישה לעוזרים',
    never: 'העוזר אף פעם לא רואה דרכונים ומסמכים.',
    sharing: 'מה שהוא קורא, גם מה שכתבו אחרים בקבוצה, מגיע לחברה שמפעילה אותו.',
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
  /** The main screen's line. It promises only what the switch allows. */
  wayIn: {
    newcomer: 'אפשר גם דרך עוזר ה-AI שלכם',
    ask: 'לשאול על הטיולים בעוזר ה-AI שלכם',
    plan: 'לתכנן טיול בעוזר ה-AI שלכם',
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
    show: 'הצג מה יועתק',
    hide: 'הסתר',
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
