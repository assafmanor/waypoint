// The two lines of code at the bottom of a passport (ICAO 9303, TD3), from text that was read
// off a picture and so has mistakes in it. Each number carries a check digit, which is what
// tells a right reading from a wrong one: what fails its check is dropped, never guessed.

export interface PassportDetails {
  /** As the code spells it, in Latin letters. It has no check digit. */
  name: string;
  /** Absent when two readings of it both pass their check. */
  number?: string;
  /** YYYY-MM-DD */
  expiresOn: string;
}

const LINE = 44;
/** A reader sometimes sees a character twice. */
const MAX_EXTRA = 2;
const VALUES = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LETTER_TO_DIGIT: Record<string, string> = {
  O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', T: '1', Z: '2', S: '5', G: '6', B: '8',
}; // prettier-ignore
const DIGIT_TO_LETTER: Record<string, string> = {
  0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B',
}; // prettier-ignore

const digits = (s: string) => s.replace(/[A-Z]/g, (c) => LETTER_TO_DIGIT[c] ?? c);
const letters = (s: string) => s.replace(/\d/g, (c) => DIGIT_TO_LETTER[c] ?? c);

export function checkDigit(s: string): string {
  const sum = [...s].reduce(
    (total, c, i) => total + Math.max(0, VALUES.indexOf(c)) * [7, 3, 1][i % 3]!,
    0,
  );
  return String(sum % 10);
}
const passes = (dated: string) =>
  /^\d{7}$/.test(dated) && checkDigit(dated.slice(0, 6)) === dated[6];

/** Every reading of `raw` with its O's and 0's swapped, fewest swaps first. */
function swaps(raw: string): { text: string; count: number }[] {
  const at = [...raw].flatMap((c, i) => (c === 'O' || c === '0' ? [i] : []));
  return Array.from({ length: 1 << at.length }, (_, mask) => {
    const chars = [...raw];
    const chosen = at.filter((_, bit) => (mask >> bit) & 1);
    for (const i of chosen) chars[i] = chars[i] === 'O' ? '0' : 'O';
    return { text: chars.join(''), count: chosen.length };
  }).sort((a, b) => a.count - b.count);
}

/** G and 6 have the same check digit, so the check can't tell them apart. A G among nothing but
 *  digits is a 6: countries with letters in their numbers use more than one or put it first. */
const sixes = (number: string) => (/^\d+G\d*$/.test(number) ? number.replace('G', '6') : number);

function readNumbers(line: string): { number?: string; expiresOn: string } | null {
  const born = digits(line.slice(13, 20));
  const expires = digits(line.slice(21, 28));
  const numberCheck = digits(line[9]!);
  const [optionalCheck, wholeCheck] = digits(line.slice(42));
  if (!passes(born) || !passes(expires) || !/[MFX<]/.test(line[20]!)) return null;

  const rest = born + expires + line.slice(28, 42) + optionalCheck;
  const fitting = swaps(line.slice(0, 9)).filter(
    ({ text }) =>
      checkDigit(text) === numberCheck && checkDigit(text + numberCheck + rest) === wholeCheck,
  );
  const [best, next] = fitting;
  if (!best) return null;
  const expiresOn = `20${expires.slice(0, 2)}-${expires.slice(2, 4)}-${expires.slice(4, 6)}`;
  return {
    expiresOn,
    ...(best.count !== next?.count && { number: sixes(best.text.replace(/</g, '')) }),
  };
}

/** `line` at its right length, with each way of leaving out the characters that are too many. */
function trimmed(line: string): string[] {
  let found = [line];
  while (found[0]!.length > LINE) {
    found = [
      ...new Set(found.flatMap((s) => [...s].map((_, i) => s.slice(0, i) + s.slice(i + 1)))),
    ];
  }
  return found;
}

function readName(line: string): string {
  const [surname = '', given = ''] = letters(line.slice(5)).split('<<');
  return [given, surname]
    .join(' ')
    .replace(/</g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** The passport in this text, or null when there is none that passes its checks. */
export function readPassportCode(text: string): PassportDetails | null {
  const lines = text.split('\n').map((line) => line.replace(/[^A-Z0-9<]/g, ''));
  for (const [i, line] of lines.entries()) {
    if (line.length < LINE || line.length > LINE + MAX_EXTRA) continue;
    const above = lines.slice(0, i).findLast((one) => /^P.{4,}<</.test(one));
    if (!above) continue;
    const readings = new Map(
      trimmed(line).flatMap((one) => {
        const numbers = readNumbers(one);
        return numbers ? [[JSON.stringify(numbers), numbers] as const] : [];
      }),
    );
    if (readings.size !== 1) continue;
    const [numbers] = readings.values();
    return { name: readName(above), ...numbers! };
  }
  return null;
}
