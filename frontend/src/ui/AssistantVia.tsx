// "An assistant made the last change here" (ADR-0245): a glyph on the row, because rows carry
// glyphs only (ADR-0174 §8), and the whole sentence once the item is open.
import { useMemo } from 'react';
import type { AssistantMark } from '@waypoint/shared';
import { assistantCopy } from '../i18n/he-assistant';
import { agoLabel } from '../lib/duration';
import { resolveHostContext, type HostRef } from '../lib/host-context';
import { useClock } from '../lib/useClock';
import { useTrip } from '../state/trip-state';
import { Icon } from './Icon';
import './assistant-via.css';

type Item = HostRef | { kind: 'task'; id: string };

/** A booking and its event are one thing to a reader, so either one's mark answers for both. */
export function useAssistantMark({ kind, id }: Item): AssistantMark | undefined {
  const { assistantMarks, hostContexts } = useTrip();
  return useMemo(() => {
    if (assistantMarks.length === 0) return undefined;
    const paired = kind === 'event' || kind === 'booking';
    const items = paired
      ? resolveHostContext(hostContexts, { kind, id }).members.filter((m) => m.kind !== 'place')
      : [{ kind, id }];
    return assistantMarks
      .filter((mark) => items.some((i) => i.kind === mark.entityType && i.id === mark.entityId))
      .sort((a, b) => b.changedAt.localeCompare(a.changedAt))[0];
  }, [assistantMarks, hostContexts, kind, id]);
}

export function AssistantVia({ item }: { item: Item }) {
  return <AssistantGlyph mark={useAssistantMark(item)} />;
}

/** For a row that takes its marks as props instead of reading the trip. */
export function AssistantGlyph({ mark }: { mark: AssistantMark | undefined }) {
  if (!mark) return null;
  const label = assistantCopy.mark.label(mark.assistant.name);
  return (
    <span className="via-mark" role="img" aria-label={label} title={label}>
      <Icon name="assistant" />
    </span>
  );
}

export function AssistantViaLine({ item }: { item: Item }) {
  const mark = useAssistantMark(item);
  return mark ? <ViaLine mark={mark} /> : null;
}

function ViaLine({ mark }: { mark: AssistantMark }) {
  const { users } = useTrip();
  const now = useClock();
  const person = users.find((user) => user.id === mark.actorUserId)?.displayName;
  return (
    <p className="via-line">
      <Icon name="assistant" />
      <span>
        {assistantCopy.mark.last}{' '}
        <b>
          {person && (
            <>
              <bdi>{person}</bdi>,{' '}
            </>
          )}
          {assistantCopy.updates.through} <bdi>{mark.assistant.name}</bdi>
        </b>{' '}
        · {agoLabel(mark.changedAt, now.getTime())}
      </span>
    </p>
  );
}
