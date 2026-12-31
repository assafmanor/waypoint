import { describe, expect, it } from 'vitest';
import type { AssistantMark } from '@waypoint/shared';
import { marksAfterChange } from './assistant-marks';

const mark: AssistantMark = {
  entityType: 'event',
  entityId: 'e1',
  actorUserId: 'dana',
  assistant: { requestId: 'r1', name: 'Claude' },
  changedAt: '2026-12-31T10:00:00.000Z',
};
const edit = { entityType: 'event', entityId: 'e1', action: 'update' } as const;

describe('marksAfterChange (ADR-0245)', () => {
  it('marks what an assistant changed, once', () => {
    const change = { ...edit, ...mark, createdAt: '2026-12-31T11:00:00.000Z' };
    expect(marksAfterChange([mark], change)).toEqual([
      { ...mark, changedAt: '2026-12-31T11:00:00.000Z' },
    ]);
  });
  it('takes the mark off after an edit by hand, and after a delete', () => {
    expect(marksAfterChange([mark], edit)).toEqual([]);
    expect(marksAfterChange([mark], { ...edit, ...mark, action: 'delete' })).toEqual([]);
  });
  it('returns the same array when the change is about something else', () => {
    const marks = [mark];
    expect(marksAfterChange(marks, { ...edit, entityId: 'e2' })).toBe(marks);
  });
});
