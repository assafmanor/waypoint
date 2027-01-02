import { describe, expect, it } from 'vitest';
import { checkDigit, readPassportCode } from './passport-mrz';

// The invented passport of ICAO 9303 itself.
const NAME = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const NUMBERS = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';
const ANNA = { name: 'Anna Maria Eriksson', number: 'L898902C3', expiresOn: '2012-04-15' };

/** A second line with right check digits. */
const line = (number: string, expires = '310314') => {
  const padded = number.padEnd(9, '<');
  const born = '900101';
  const optional = '<'.repeat(14);
  const checked = (s: string) => s + checkDigit(s);
  const whole = checked(padded) + checked(born) + checked(expires) + optional + '<';
  return `${checked(padded)}UTO${checked(born)}F${checked(expires)}${optional}<${checkDigit(whole)}`;
};

describe('readPassportCode', () => {
  it('reads the specimen, with other text around it', () => {
    expect(readPassportCode(`PASSPORT\nUTOPIA 12\n\n${NAME}\n\n${NUMBERS}\nx`)).toEqual(ANNA);
  });

  it('forgives what readers mix up: 0 for O, spaces, a character seen twice', () => {
    const country = NUMBERS.replace('UTO', 'UT0');
    expect(readPassportCode(`${NAME}\n${country}`)).toEqual(ANNA);
    expect(readPassportCode(`${NAME}\n${NUMBERS.replace('UTO', 'UTO ')}`)).toEqual(ANNA);
    expect(readPassportCode(`${NAME}\n${NUMBERS.replace('UTO', 'UTOO')}`)).toEqual(ANNA);
    expect(readPassportCode(`P<UT0LEVI<<Y0AV<<<<<<<\n${line('12345678')}`)?.name).toBe('Yoav Levi');
  });

  it('puts an O back in a number when only that passes the check', () => {
    const read = line('B0O8S51Z2').replace('B0O', 'B00');
    expect(readPassportCode(`${NAME}\n${read}`)?.number).toBe('B0O8S51Z2');
  });

  it('reads a lone G among digits as a 6, which the check digit cannot tell apart', () => {
    const read = line('12345678').replace('5678', '5G78');
    expect(readPassportCode(`${NAME}\n${read}`)?.number).toBe('12345678');
  });

  it('gives nothing when a number fails its check', () => {
    expect(readPassportCode(`${NAME}\n${NUMBERS.replace('120415', '130415')}`)).toBeNull();
    expect(readPassportCode(`${NAME}\n${NUMBERS.replace('L898', 'L398')}`)).toBeNull();
  });

  it('gives nothing for text that is not a passport', () => {
    expect(readPassportCode('Policy 2027 <<< cover USD 1,000,000\n'.repeat(40))).toBeNull();
    expect(readPassportCode('')).toBeNull();
  });
});
