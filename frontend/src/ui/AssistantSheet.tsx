// The trip's door to AI assistants (ADR-0245): the header button and the sheet it opens.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CONTROL_ICON } from '../constants';
import { assistantCopy } from '../i18n/he-assistant';
import { assistantMay, assistantsAreOn } from '../lib/assistant-access';
import { useAssistantConnections } from '../lib/useAssistantConnections';
import { tripText, tripTextLines } from '../lib/trip-text';
import { useAuth } from '../state/auth-state';
import { ASSISTANTS_FROM_TRIP, CONNECT_ASSISTANT_FROM_TRIP } from '../state/nav-state';
import { useTrip } from '../state/trip-state';
import { Icon } from './Icon';
import { Collapsible, CollapseToggle } from './primitives/Collapsible';
import { FormError } from './primitives/FormError';
import { Sheet } from './Sheet';
import { useToast } from './Toast';
import './assistant-sheet.css';

const words = assistantCopy.sheet;
const copy = assistantCopy.copyTrip;

/** The mark on the trip header. The word lives in the sheet: a labelled button would cost
 *  the trip's name its room at 360px. */
export function AssistantButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="assistant-btn" onClick={onOpen} aria-label={words.open}>
      <span className="assistant-mark">
        <Icon name="assistant" />
      </span>
    </button>
  );
}

/** Every way to bring an assistant to this trip, one section each (ADR-0245). */
export function AssistantSheet({ onClose }: { onClose: () => void }) {
  const { me } = useAuth();
  const connects = assistantsAreOn(me);
  return (
    <Sheet title={words.title} onClose={onClose}>
      <div className="assistant">
        <div className="assistant-hero">
          <span className="assistant-mark" aria-hidden="true">
            <Icon name="assistant" />
          </span>
          <div>
            <p className="assistant-lead">{words.lead}</p>
            <p className="assistant-where">{words.where}</p>
          </div>
        </div>
        {connects && <ConnectSection />}
        <CopyTrip onCopied={onClose} secondary={connects} />
      </div>
    </Sheet>
  );
}

function ConnectSection() {
  const { me } = useAuth();
  const { trip } = useTrip();
  const navigate = useNavigate();
  const { connections } = useAssistantConnections();
  const connect = assistantCopy.connectTrip;
  // Connecting would still work, but not for the trip this sheet is about.
  const blocked = trip.assistantsAllowed === false;
  const hint = assistantMay(me, 'plans') ? connect.hintPlans : connect.hintRead;

  return (
    <section className="copy-trip" aria-labelledby="connect-trip-title">
      <div>
        <h3 className="copy-trip-title" id="connect-trip-title">
          {connect.title}
        </h3>
        <p className="copy-trip-hint">{blocked ? connect.blocked : hint}</p>
      </div>
      {!blocked && (
        <button
          type="button"
          className="copy-trip-go"
          onClick={() => navigate(CONNECT_ASSISTANT_FROM_TRIP)}
        >
          {connect.action}
        </button>
      )}
      {connections !== null && connections.length > 0 && (
        <button
          type="button"
          className="assistant-manage"
          onClick={() => navigate(ASSISTANTS_FROM_TRIP)}
        >
          {connect.manage}
        </button>
      )}
    </section>
  );
}

function CopyTrip({ onCopied, secondary }: { onCopied: () => void; secondary: boolean }) {
  const { trip, maybeItems, enrichments, zoneEvidence } = useTrip();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const lines = useMemo(
    () => tripTextLines({ trip, maybeItems, enrichments, zoneEvidence }),
    [trip, maybeItems, enrichments, zoneEvidence],
  );

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(tripText(lines));
    } catch {
      setFailed(true);
      return;
    }
    toast(CONTROL_ICON.clipboard, copy.copied);
    onCopied();
  };

  const preview = (
    <>
      {/* Focusable because it scrolls: a keyboard has no other way down it. */}
      <div className="copy-trip-text" role="region" aria-label={copy.preview} tabIndex={0}>
        {lines.map((line, i) => (
          <p key={i} className={line.heading ? 'is-heading' : undefined}>
            {line.text}
          </p>
        ))}
      </div>
      <div className="copy-trip-safe">
        <Icon name="lock" />
        <div>
          <p>{copy.excluded}</p>
          <p className="copy-trip-check">{copy.check}</p>
        </div>
      </div>
    </>
  );

  return (
    <section className="copy-trip" aria-labelledby="copy-trip-title">
      <div>
        <h3 className="copy-trip-title" id="copy-trip-title">
          {copy.title}
        </h3>
        <p className="copy-trip-hint">{copy.hint}</p>
      </div>
      {/* Beside connecting this is the second way, so its preview waits to be asked for. */}
      {secondary ? (
        <>
          <CollapseToggle
            expanded={open}
            onToggle={() => setOpen((was) => !was)}
            expandLabel={copy.show}
            collapseLabel={copy.hide}
            className="copy-trip-toggle"
          />
          <Collapsible expanded={open}>
            <div className="copy-trip" inert={!open}>
              {preview}
            </div>
          </Collapsible>
        </>
      ) : (
        preview
      )}
      {failed && <FormError>{copy.failed}</FormError>}
      <button
        type="button"
        className={`copy-trip-go${secondary ? ' is-second' : ''}`}
        onClick={() => void copyText()}
      >
        <Icon name="clipboard" /> {copy.copy}
      </button>
    </section>
  );
}
