// The trip's door to AI assistants (ADR-0245): the header button and the sheet it opens.
import { useMemo, useState } from 'react';
import { CONTROL_ICON } from '../constants';
import { assistantCopy } from '../i18n/he-assistant';
import { tripText, tripTextLines } from '../lib/trip-text';
import { useTrip } from '../state/trip-state';
import { Icon } from './Icon';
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
        <Icon name="sparkle" />
      </span>
    </button>
  );
}

/** Every way to bring an assistant to this trip, one section each (ADR-0245). Connecting an
 *  assistant lands here as a section above copying. */
export function AssistantSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title={words.title} onClose={onClose}>
      <div className="assistant">
        <div className="assistant-hero">
          <span className="assistant-mark" aria-hidden="true">
            <Icon name="sparkle" />
          </span>
          <p className="assistant-lead">{words.lead}</p>
          <ul className="assistant-asks">
            {words.examples.map((ask) => (
              <li key={ask}>{ask}</li>
            ))}
          </ul>
        </div>
        <CopyTrip onCopied={onClose} />
      </div>
    </Sheet>
  );
}

function CopyTrip({ onCopied }: { onCopied: () => void }) {
  const { trip, maybeItems, enrichments, zoneEvidence } = useTrip();
  const toast = useToast();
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

  return (
    <section className="copy-trip" aria-labelledby="copy-trip-title">
      <div>
        <h3 className="copy-trip-title" id="copy-trip-title">
          {copy.title}
        </h3>
        <p className="copy-trip-hint">{copy.hint}</p>
      </div>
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
      {failed && <FormError>{copy.failed}</FormError>}
      <button type="button" className="copy-trip-go" onClick={() => void copyText()}>
        <Icon name="clipboard" /> {copy.copy}
      </button>
    </section>
  );
}
