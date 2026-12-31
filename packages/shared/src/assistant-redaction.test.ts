import { describe, expect, it } from 'vitest';
import { redactForAssistant } from './assistant-redaction';

describe('redactForAssistant', () => {
  it.each([
    'טיסה ב-2027-04-12',
    'מ-12.04.2027 עד 15.04.2027',
    '12/4/27 בבוקר',
    '2027-04-12 09:00-10:30',
    'פתוח 10-12 14-16 18-20',
    'LY315 לטוקיו',
    'NH-106, טרמינל 3',
    'Route 66 · Shibuya109',
    'אישור הגעה עד 19:30',
    'reservation 19:30',
    'code of conduct',
    'כרטיס 1500USD',
    'הסיסמה אצל דני',
    'WiFi: לאסוף בשדה התעופה',
    '35.6762, 139.6503',
    '- ראמן בגיון',
    'https://www.japan-guide.com/e/e3902.html',
    'google.com/maps/place/Kiyomizu-dera',
  ])('keeps the plan: %s', (text) => {
    expect(redactForAssistant(text)).toBe(text);
  });

  it.each([
    ['מלון X7K9QP', 'X7K9QP'],
    ['מלון x7k9qp', 'x7k9qp'],
    ['אישור KEF-4821', '4821'],
    ['דירה 4B/7731', '7731'],
    ['confirmation: QWERTY', 'QWERTY'],
    ['confirmation number LY3151', 'LY3151'],
    ['PIN 4482', '4482'],
    ['קוד לדלת: 4471#', '4471'],
    ['מספר הזמנה 48213', '48213'],
    ['דרכון 23456789', '23456789'],
    ['הזמנה 4829.103.847', '103'],
    ['כרטיס 4580 1234 5678 9012', '5678'],
    ['סיסמה: sunny day', 'sunny'],
    ['password hunter', 'hunter'],
    ['WiFi: Granbell / 8829granbell', 'ranbell'],
    ['dana@example.com', 'example'],
    ['call +972-50-123-4567', '4567'],
    ['ב-2027-04-12 להתקשר 050-123-4567', '4567'],
    ['https://travelive.app/join/7Kq2mBxY', '7Kq2mBxY'],
    ['travelive.app/s/7Kq2mBxY', 'travelive'],
    ['https://staging.example.com/s/7Kq2mBxY', '7Kq2mBxY'],
    ['https://chat.whatsapp.com/KsPqLmNoAbCdEfGhIjKlMn', 'KsPq'],
    ['https://booking.com/manage?conf=77&pin=12', 'pin'],
    ['https://booking.com/trip/X7K9QP', 'X7K9QP'],
    ['https://dana:pw@example.com/x', 'pw'],
  ])('removes the secret from %s', (text, secret) => {
    expect(redactForAssistant(text)).not.toContain(secret);
  });

  it('keeps the words, the dates and where a link points around what it removed', () => {
    expect(redactForAssistant('צ׳ק-אין 2027-04-12 (X7K9QP) במלון')).toBe(
      'צ׳ק-אין 2027-04-12 במלון',
    );
    expect(redactForAssistant('ראו https://booking.com/hotel?label=abc.')).toBe(
      'ראו https://booking.com/hotel.',
    );
  });

  it('removes a value the caller knows is secret, whatever its shape', () => {
    expect(redactForAssistant('מלון סאקורה, Blossom', ['blossom'])).toBe('מלון סאקורה');
    expect(redactForAssistant('Blossoming trees', ['blossom'])).toBe('Blossoming trees');
    expect(redactForAssistant('a+b(c) here', ['a+b(c)'])).toBe('here');
  });

  it('leaves nothing of a string that was only a secret', () => {
    expect(redactForAssistant('X7K9QP')).toBe('');
  });
});
