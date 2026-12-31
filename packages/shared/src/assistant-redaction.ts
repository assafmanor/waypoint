/**
 * **The code filter for text a person hands to their own AI assistant** (ADR-0245).
 *
 * Not `redactNarrativeText` with a flag: that one runs over text for strangers and may delete
 * too much, so it eats `2027-04-12` as a phone number and every link. An assistant asked about
 * a trip needs its dates, and the codes it must not see (`X7K9QP`) carry no separator.
 *
 * Defence in depth and not the defence: the caller never reads a secret FIELD, and this
 * catches what somebody typed into free text. A code made only of letters, or a word used as
 * a password with no label beside it, still passes.
 */

import type { Booking } from './entities';

const HEBREW = /[\u0590-\u05FF]/u;
const LETTER = /[A-Za-z]/u;
const DIGIT = /\d/u;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;

/** A password can be several ordinary words, so a labelled one takes the rest of its segment.
 *  `WiFi` alone also labels harmless facts, hence `isWifiSecret`. */
const PASSWORD =
  /(ה?סיסמ(?:ה|ת|א)(?:\s+ה?(?:wi-?fi|רשת|אינטרנט))?|\b(?:password|passcode|passwd|pwd)\b)(\s*(?:[:=\-–]|is\b|היא\b)?\s*)([^\n·]*)/giu;
const WIFI = /(\bwi-?fi\b|ווי?יי?[ -]?פיי?)(\s*[:=\-–]?\s*)([^\n·]*)/giu;

/** Words that announce a code. The value must look like one (`isLabelledCode`), so
 *  `אישור הגעה` and `code of conduct` stay. */
const LABELLED =
  /((?:ה?קוד|אישור|מספר\s+ה?(?:הזמנה|אישור|דרכון)|דרכון|כספת|\b(?:confirmation|conf|booking\s+ref(?:erence)?|reservation|reference|ref|record\s+locator|pnr|passport|pin|code)\b)(?:\s+(?:number|code|no\.?|(?:ה?(?:הזמנה|אישור|כניסה|דלת|כספת)|ל?(?:דלת|כספת|כניסה))))*)(\s*(?:[:#=\-–]|is\b|הוא\b)?\s*#?)([A-Za-z0-9][A-Za-z0-9#*/-]*)/giu;

const LINK =
  /(?:\bhttps?:\/\/|\bwww\.)[^\s<>"']+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|app|co|il|jp|me|gl|be|ly|info|travel)\b(?:\/[^\s<>"']*)?/giu;

const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0?[1-9]|1[0-2])';
const YEAR = '(?:19|20)\\d{2}';
const DATE = new RegExp(
  `(?<![\\d./-])(?:${YEAR}([-/.])${MONTH}\\1${DAY}|${DAY}([-/.])${MONTH}\\2(?:${YEAR}|\\d{2}))(?![\\d/]|[-.]\\d)`,
  'gu',
);

/** Digits however they are grouped; `isLongNumber` decides. */
const NUMBER_RUN = /(?<![\p{L}\d:.,])[+(]?\d[\d\s().-]{4,}\d(?![\p{L}\d:])/gu;
const TOKEN = /(?<![\p{L}\d])[A-Za-z0-9]+(?:[-/][A-Za-z0-9]+)*(?![\p{L}\d])/gu;

/** `LY315`, `W6 1234`, `NH-106`: the itinerary, and the shape of very few real codes. */
const FLIGHT_NUMBER = /^(?:[A-Z]{2}-?|[A-Z]\d|\d[A-Z])\d{1,4}$/u;
const AMOUNT =
  /^(?:\d+(?:AM|PM|KM|KG|GB|MIN|USD|EUR|GBP|ILS|NIS|JPY|YEN)|(?:USD|EUR|GBP|ILS|NIS|JPY|YEN)\d+)$/u;
const CLOCK = /^\d{1,2}:\d{2}/u;

const MIN_CODE_LENGTH = 5;
const MIN_LABELLED_CODE_LENGTH = 4;
const MIN_KNOWN_SECRET_LENGTH = 4;
const MIN_PHONE_DIGITS = 7;
const MIN_NUMBER_DIGITS = 9;
/** Letters and digits changing places this often is a generated string, whatever its case:
 *  `x7k9qp` against `route66`. */
const MIN_SWITCHES = 3;
/** An unbroken run this long in a link is the link's own key (a shared document, a group chat). */
const LINK_KEY_LENGTH = 16;

const switches = (text: string): number =>
  [...text].filter((c, i) => i > 0 && DIGIT.test(c) !== DIGIT.test(text[i - 1]!)).length;

function isCode(token: string): boolean {
  const bare = token.replace(/[-/]/gu, '');
  if (bare.length < MIN_CODE_LENGTH || !LETTER.test(bare) || !DIGIT.test(bare)) return false;
  if (FLIGHT_NUMBER.test(token) || AMOUNT.test(token)) return false;
  return bare === bare.toUpperCase() || (bare === token && switches(bare) >= MIN_SWITCHES);
}

const isLabelledCode = (value: string): boolean =>
  value.length >= MIN_LABELLED_CODE_LENGTH &&
  (DIGIT.test(value) || (LETTER.test(value) && value === value.toUpperCase()));

const isWifiSecret = (value: string): boolean => LETTER.test(value) || DIGIT.test(value);

function isLongNumber(run: string): boolean {
  const digits = run.replace(/\D/gu, '').length;
  if (digits < MIN_PHONE_DIGITS) return false;
  // A phone, or one unbroken reference number.
  if (/^(?:[+(0]|\d+$)/u.test(run)) return true;
  // Grouped: a card or a reservation number, but not `10-12 14-16 18-20`.
  return digits >= MIN_NUMBER_DIGITS && /\d{3}/u.test(run);
}

/** Keep where a link points and drop what could make it a key: the query, the fragment, a
 *  code in the path. A link into Travelive itself goes whole, since `/join/` and `/s/` codes
 *  ARE the permission. */
function safeLink(link: string): string {
  const [, raw = '', trailing = ''] = /^(.*?)([.,;:!?)\]]*)$/u.exec(link) ?? [];
  let url: URL;
  try {
    url = new URL(/^https?:/iu.test(raw) ? raw : `https://${raw}`);
  } catch {
    return trailing;
  }
  const ours = /(?:^|\.)travelive\.app$/iu.test(url.hostname);
  if (ours || url.username || /^\/(?:join|s)\//u.test(url.pathname)) return trailing;
  let segments: string[];
  try {
    segments = decodeURIComponent(url.pathname).split('/');
  } catch {
    segments = [url.pathname];
  }
  const keyed = segments.some(
    (segment) =>
      isCode(segment) ||
      /\d{7,}/u.test(segment) ||
      segment
        .split(/[-_.]/u)
        .some(
          (part) =>
            part.length >= LINK_KEY_LENGTH &&
            (DIGIT.test(part) || (/[a-z]/u.test(part) && /[A-Z]/u.test(part))),
        ),
  );
  const scheme = /^https?:\/\//iu.exec(raw)?.[0] ?? '';
  const path = keyed || url.pathname === '/' ? '' : url.pathname;
  return `${scheme}${url.host}${path}${trailing}`;
}

const redactPlain = (text: string): string =>
  text
    .replace(LABELLED, (whole, label: string, _gap: string, value: string, at: number) => {
      const isClock = CLOCK.test(
        whole.slice(whole.length - value.length) + text.slice(at + whole.length),
      );
      return isLabelledCode(value) && !isClock ? label : whole;
    })
    .replace(TOKEN, (token) => (isCode(token) ? ' ' : token))
    .replace(NUMBER_RUN, (run) => (isLongNumber(run) ? ' ' : run));

/** Run `inside` on what `pattern` matches and `outside` on everything between. */
function splitOn(
  text: string,
  pattern: RegExp,
  inside: (match: string) => string,
  outside: (rest: string) => string,
): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    out += outside(text.slice(last, match.index)) + inside(match[0]);
    last = match.index + match[0].length;
  }
  return out + outside(text.slice(last));
}

const tidyLine = (line: string): string =>
  line
    .replace(/\(\s*\)|\[\s*\]|"\s*"/gu, ' ')
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/\s+([,.;])/gu, '$1')
    .replace(/^[\s,·]+|[\s,·:#=–-]+$/gu, '');

function redactLine(line: string): string {
  const unlabelled = line
    .replace(EMAIL, ' ')
    .replace(PASSWORD, (whole, label: string, gap: string, value: string) =>
      // `הסיסמה אצל דני` says where the password is, not what it is.
      /[:=]/u.test(gap) || !HEBREW.test(value) || DIGIT.test(value) ? label : whole,
    )
    .replace(WIFI, (whole, label: string, _gap: string, value: string) =>
      isWifiSecret(value) ? label : whole,
    );
  const redacted = splitOn(unlabelled, LINK, safeLink, (rest) =>
    splitOn(rest, DATE, (date) => date, redactPlain),
  );
  return redacted === line ? line : tidyLine(redacted);
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * @param knownSecrets values the caller holds in their own fields (a booking's code, a WiFi
 * password). Each is removed wherever somebody repeated it, whatever its shape.
 */
export function redactForAssistant(text: string, knownSecrets: readonly string[] = []): string {
  const known = knownSecrets
    .map((secret) => secret.trim())
    .filter((secret) => secret.length >= MIN_KNOWN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  const withoutKnown =
    known.length > 0
      ? text.replace(
          new RegExp(`(?<![\\p{L}\\d])(?:${known.join('|')})(?![\\p{L}\\d])`, 'giu'),
          ' ',
        )
      : text;
  const redacted = withoutKnown.split('\n').map(redactLine).join('\n');
  return withoutKnown === text ? redacted : redacted.split('\n').map(tidyLine).join('\n');
}

/** The secrets a trip holds in its own fields, for `redactForAssistant`'s `knownSecrets`. */
export function tripSecrets(
  bookings: readonly Pick<Booking, 'confirmationCode' | 'details'>[],
): string[] {
  return bookings.flatMap((booking) => {
    const wifi = booking.details?.wifi as { password?: unknown } | undefined;
    return [booking.confirmationCode, wifi?.password].filter(
      (value): value is string => typeof value === 'string',
    );
  });
}
