import { describe, expect, it } from 'vitest';
import { renderCalendar } from './ics';

const entry = (title: string) => ({
  eventId: 'e1',
  title,
  updatedAt: new Date('2099-01-01T00:00:00Z'),
  allDay: false as const,
  start: new Date('2099-03-13T11:00:00Z'),
});

describe('renderCalendar', () => {
  it('does not let a title write lines of its own', () => {
    const ics = renderCalendar('trip', [entry('a\r\nEND:VEVENT\nb, c; d\\e')]);
    expect(ics.match(/^END:VEVENT/gm)).toHaveLength(1);
    expect(ics).toContain('SUMMARY:a\\nEND:VEVENT\\nb\\, c\\; d\\\\e');
  });

  it('folds by bytes, between characters, and loses nothing', () => {
    const title = 'ארוחת ערב 🍜 '.repeat(20).trim();
    const ics = renderCalendar('trip', [entry(title)]);
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(ics).not.toContain('\uFFFD');
    expect(ics.replaceAll('\r\n ', '')).toContain(`SUMMARY:${title}`);
  });
});
