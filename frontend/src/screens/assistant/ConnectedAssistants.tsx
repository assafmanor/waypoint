// The person's connected assistants (ADR-0245): the device list's row, plus what each may do.
// Permissions are shown and never edited here; disconnect and reconnect.
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AssistantConnection, Trip } from '@waypoint/shared';
import { CONTROL_ICON, DOT_SEPARATOR } from '../../constants';
import { assistantCopy } from '../../i18n/he-assistant';
import { assistantsAreOn } from '../../lib/assistant-access';
import { disconnectAssistant } from '../../lib/assistant-api';
import { agoLabel } from '../../lib/duration';
import { useIsOffline } from '../../lib/outbox';
import { useAssistantConnections } from '../../lib/useAssistantConnections';
import { useClock } from '../../lib/useClock';
import { useTripList } from '../../lib/useTripList';
import { useAuth } from '../../state/auth-state';
import { connectFromList } from '../../state/nav-state';
import { Icon, type IconName } from '../../ui/Icon';
import { ConfirmDialog } from '../../ui/primitives/ConfirmDialog';
import { useToast } from '../../ui/Toast';
import { AssistantScreen } from './AssistantScreen';
import './assistant.css';

const copy = assistantCopy.connected;

/** `/settings/assistants`: what is connected, and disconnecting it. */
export default function ConnectedAssistants() {
  const { me } = useAuth();
  return <AssistantScreen title={copy.title}>{assistantsAreOn(me) && <List />}</AssistantScreen>;
}

function List() {
  const { connections, failed, refresh } = useAssistantConnections();
  const trips = useTripList();
  const offline = useIsOffline();
  const now = useClock().getTime();
  const navigate = useNavigate();
  const { search } = useLocation();
  const toast = useToast();
  const [leaving, setLeaving] = useState<AssistantConnection | null>(null);
  const some = connections !== null && connections.length > 0;

  const disconnect = async (connection: AssistantConnection) => {
    setLeaving(null);
    try {
      await disconnectAssistant(connection.id);
      toast(CONTROL_ICON.done, copy.disconnected);
    } catch {
      toast(CONTROL_ICON.warn, copy.disconnectFailed);
    }
    await refresh();
  };

  return (
    <>
      {some && <div className="set-sec-title">{copy.listTitle}</div>}
      <div className="set-card asst-list">
        {connections?.map((connection) => (
          <div className="set-dev-row" key={connection.id}>
            <span className="set-dev-body">
              <span className="set-dev-name asst-name">
                <bdi>{connection.name}</bdi>
              </span>
              <span className="set-dev-sub">
                <span className="set-dev-here asst-domain">
                  <bdi>{connection.domain ?? copy.noDomain}</bdi>
                </span>
                <span className="set-dev-meta">
                  {connection.lastUsedAt
                    ? copy.used(agoLabel(connection.lastUsedAt, now))
                    : copy.unused}
                </span>
              </span>
              <span className="asst-perm">{permissionLine(connection, trips)}</span>
              {connection.secretsAllowed && (
                <span className="asst-perm is-secret">
                  <Icon name="eye" /> {copy.secrets}
                </span>
              )}
            </span>
            <button
              type="button"
              className="set-edit"
              aria-label={copy.disconnectLabel(connection.name)}
              disabled={offline}
              onClick={() => setLeaving(connection)}
            >
              {copy.disconnect}
            </button>
          </div>
        ))}
        <div className={`id-row${some ? ' asst-more' : ''}`}>
          <span className="lab">{some ? copy.another : copy.none}</span>
          <span className="val" />
          <button
            type="button"
            className="set-edit"
            disabled={offline}
            onClick={() => navigate(connectFromList(search))}
          >
            {copy.connect}
          </button>
        </div>
        {offline ? note('offline', copy.offline) : failed && note('warn', copy.failed)}
      </div>
      <div className="set-hint-block">{some ? copy.hint : copy.hintNone}</div>

      {leaving && (
        <ConfirmDialog
          tone="danger"
          title={copy.confirmTitle(leaving.name)}
          body={copy.confirmBody}
          consequence={leaving.waiting > 0 && copy.confirmWaiting(leaving.waiting)}
          confirmLabel={copy.disconnect}
          onConfirm={() => void disconnect(leaving)}
          onCancel={() => setLeaving(null)}
        />
      )}
    </>
  );
}

function note(icon: IconName, text: string) {
  return (
    <div className="set-note">
      <Icon name={icon} />
      <span>{text}</span>
    </div>
  );
}

function permissionLine(connection: AssistantConnection, trips: Trip[] | null): string {
  const may = [
    connection.permissions.includes('read') && copy.reads,
    connection.permissions.includes('plans') && copy.plans,
    connection.permissions.includes('bookings') && copy.bookings,
  ].filter(Boolean);
  return `${may.join(', ')} ${DOT_SEPARATOR} ${tripsLine(connection, trips)}`;
}

function tripsLine({ allTrips, tripIds }: AssistantConnection, trips: Trip[] | null): string {
  if (allTrips) return copy.allTrips;
  const names = tripIds.map((id) => trips?.find((trip) => trip.id === id)?.name);
  // A trip the person has since left has no name here, so the count stands in for the list.
  return copy.onlyTrips(
    names.length > 0 && names.every(Boolean) ? names.join(', ') : copy.tripCount(tripIds.length),
  );
}
