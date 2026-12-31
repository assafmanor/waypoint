// Hebrew copy for assistant access (ADR-0245), kept out of `he.ts` so that the threads building
// these screens side by side do not all edit one file. Same register rules: see the top of
// `he.ts`. "עוזר AI" is the person's own assistant; the app never speaks as one.
export const assistantCopy = {
  comingSoon: {
    title: 'בקרוב',
    body: 'המסך הזה עוד לא מוכן',
  },
  connect: { title: 'חיבור עוזר AI' },
  connected: { title: 'עוזרים מחוברים' },
  permission: { title: 'אישור חיבור' },
  approval: { title: 'אישור שינוי' },
} as const;
