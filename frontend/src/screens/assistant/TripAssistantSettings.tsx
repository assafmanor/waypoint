// The trip admin's two switches (ADR-0245). Everyone else reads the same two answers, because
// it is the whole group's plan that a member's assistant would see.
import { assistantCopy } from '../../i18n/he-assistant';
import { assistantMay } from '../../lib/assistant-access';
import { useAuth } from '../../state/auth-state';
import { useTrip } from '../../state/trip-state';
import { Icon } from '../../ui/Icon';
import { Switch } from '../../ui/primitives/Switch';
import './assistant.css';

const copy = assistantCopy.trip;

export function TripAssistantSettings({ isAdmin }: { isAdmin: boolean }) {
  const { me } = useAuth();
  const { trip, settings } = useTrip();
  // Absent reads as the column default: allowed, and secrets hidden.
  const allowed = trip.assistantsAllowed ?? true;
  const secrets = allowed && (trip.assistantSecretsAllowed ?? false);

  // The verb rolls back and says so itself.
  const save = (input: Parameters<typeof settings.updateTrip>[0]) =>
    void settings.updateTrip(input).catch(() => {});

  return (
    <>
      <div className="set-sec-title">{copy.title}</div>
      <div className="set-card">
        <div className="id-row">
          <span className="lab">{copy.allowed}</span>
          <span className="val" />
          {isAdmin ? (
            <Switch
              checked={allowed}
              onChange={(next) => save({ assistantsAllowed: next })}
              ariaLabel={copy.allowed}
            />
          ) : (
            <span className="val dim asst-fixed">{allowed ? copy.on : copy.off}</span>
          )}
        </div>
        <div className="id-row">
          <span className={`lab${allowed ? '' : ' asst-off'}`}>{copy.secrets}</span>
          <span className="val" />
          {isAdmin ? (
            <Switch
              checked={secrets}
              onChange={(next) => save({ assistantSecretsAllowed: next })}
              ariaLabel={copy.secrets}
              disabled={!allowed}
            />
          ) : (
            <span className="val dim asst-fixed">{secrets ? copy.secretsOn : copy.secretsOff}</span>
          )}
        </div>
        {(!allowed || !isAdmin) && (
          <div className="set-note">
            <Icon name="lock" />
            <span>
              {allowed ? copy.peer : copy.blocked}
              {!allowed && assistantMay(me, 'bookings') && ` ${copy.blockedWaiting}`}
            </span>
          </div>
        )}
      </div>
      <div className="set-hint-block">{copy.sharing}</div>
      {allowed && (
        <div className="set-hint-block">{secrets ? copy.secretsHintOn : copy.secretsHintOff}</div>
      )}
    </>
  );
}
