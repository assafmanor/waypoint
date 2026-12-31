// "Copy trip for AI" (ADR-0245): the entry in Trip Settings and the sheet it opens.
import { useMemo, useState } from 'react';
import { CONTROL_ICON } from '../constants';
import { assistantCopy } from '../i18n/he-assistant';
import { tripText, tripTextLines } from '../lib/trip-text';
import { useTrip } from '../state/trip-state';
import { Icon } from './Icon';
import { FormError } from './primitives/FormError';
import { Sheet } from './Sheet';
import { useToast } from './Toast';
import './copy-trip.css';

const copy = assistantCopy.copyTrip;

export function CopyTripSection() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="set-sec-title">{copy.section}</div>
      <button type="button" className="copy-trip-open" onClick={() => setOpen(true)}>
        <Icon name="clipboard" /> {copy.open}
      </button>
      <div className="set-hint-block">{copy.openHint}</div>
      {open && <CopyTripSheet onClose={() => setOpen(false)} />}
    </>
  );
}

function CopyTripSheet({ onClose }: { onClose: () => void }) {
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
    onClose();
  };

  return (
    <Sheet title={copy.title} onClose={onClose}>
      <div className="copy-trip">
        <h3 className="copy-trip-label" id="copy-trip-preview">
          {copy.preview}
        </h3>
        {/* Focusable because it scrolls: a keyboard has no other way down it. */}
        <div
          className="copy-trip-text"
          role="region"
          aria-labelledby="copy-trip-preview"
          tabIndex={0}
        >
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
      </div>
    </Sheet>
  );
}
