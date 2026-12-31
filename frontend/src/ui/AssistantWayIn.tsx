// The main screen's one quiet line to the connect page (ADR-0245): the header's button exists only
// inside a trip, so someone who would rather start with their assistant would never meet it.
import { useNavigate } from 'react-router-dom';
import { assistantCopy } from '../i18n/he-assistant';
import { assistantMay, assistantsAreOn } from '../lib/assistant-access';
import { useAssistantConnections } from '../lib/useAssistantConnections';
import { useAuth } from '../state/auth-state';
import { CONNECT_ASSISTANT_FROM_MAIN } from '../state/nav-state';
import { Icon } from './Icon';
import { NavArrow } from './NavArrow';
import './assistant-sheet.css';

const copy = assistantCopy.wayIn;

export function AssistantWayIn({ hasTrips, offline }: { hasTrips: boolean; offline: boolean }) {
  const { me } = useAuth();
  const canOpenTrips = assistantMay(me, 'plans');
  // Without a trip there is nothing to ask about, so the line waits until one can be opened.
  if (!assistantsAreOn(me) || (!hasTrips && !canOpenTrips)) return null;
  const words = !hasTrips ? copy.newcomer : canOpenTrips ? copy.plan : copy.ask;
  return <Line words={words} offline={offline} />;
}

function Line({ words, offline }: { words: string; offline: boolean }) {
  const navigate = useNavigate();
  const { connections } = useAssistantConnections();
  // Not before it is known: a line that shows and then leaves is louder than none.
  if (connections === null || connections.length > 0) return null;
  return (
    <button
      type="button"
      className="assistant-way"
      disabled={offline}
      onClick={() => navigate(CONNECT_ASSISTANT_FROM_MAIN)}
    >
      <span className="assistant-mark" aria-hidden="true">
        <Icon name="assistant" />
      </span>
      {words}
      <NavArrow variant="forward" />
    </button>
  );
}
