/** The words a calendar entry carries (ADR-0248). Hebrew, like every other surface. */
type Clock = string | null | undefined;

export const CALENDAR_COPY = {
  localTime: (start: string, end: Clock): string =>
    end && end !== start ? `שעון מקומי: ${start} - ${end}` : `שעון מקומי: ${start}`,
  stay: (checkIn: Clock, checkOut: Clock): string | undefined =>
    join(checkIn && `כניסה מ-${checkIn}`, checkOut && `יציאה עד ${checkOut}`),
  held: (start: Clock, end: Clock): string | undefined =>
    join(start && `ביום הראשון מ-${start}`, end && `ביום האחרון עד ${end}`),
};

const join = (...parts: Clock[]): string | undefined =>
  parts.filter(Boolean).join(' · ') || undefined;
