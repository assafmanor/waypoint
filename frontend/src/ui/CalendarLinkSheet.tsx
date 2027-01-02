// The private link for any calendar (ADR-0248 §3).
import { useCallback, useEffect, useState } from 'react';
import { CONTROL_ICON } from '../constants';
import { t } from '../i18n/he';
import { createCalendarLink, rotateCalendarLink } from '../lib/api';
import { calendarSubscribeUrl, calendarUrl, calendarUrlLabel } from '../lib/calendar-link';
import { isWebKit } from '../lib/install';
import { ErrorState } from './feedback/ErrorState';
import { LoadingState } from './feedback/LoadingState';
import { ConfirmDialog } from './primitives/ConfirmDialog';
import { FormActions } from './primitives/FormActions';
import { Modal } from './primitives/Modal';
import { useToast } from './Toast';
import { TripLinkRow } from './TripLinkRow';
import './calendar-settings.css';

const copy = t.settings.calendar;

export function CalendarLinkSheet({ tripId, onClose }: { tripId: string; onClose: () => void }) {
  const toast = useToast();
  const [path, setPath] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Only Apple's calendar subscribes from a link. It says what the phone can do, not which
  // calendar its owner uses, so the sheet gives the way into Google's here too.
  const oneTap = isWebKit();

  const load = useCallback(() => {
    setFailed(false);
    createCalendarLink(tripId).then(
      (link) => setPath(link.calendarUrl),
      () => setFailed(true),
    );
  }, [tripId]);
  useEffect(load, [load]);

  const copyLink = () => {
    if (!path) return;
    void navigator.clipboard?.writeText(calendarUrl(path));
    toast(CONTROL_ICON.clipboard, copy.copied);
  };

  const replace = () =>
    rotateCalendarLink(tripId).then(
      (link) => {
        setPath(link.calendarUrl);
        toast(CONTROL_ICON.done, copy.replaced);
      },
      () => toast(CONTROL_ICON.warn, t.toast.writeFailed),
    );

  return (
    <>
      <Modal variant="sheet" title={copy.sheetTitle} onClose={onClose}>
        {(close) => (
          <>
            <p className="cal-lead">{oneTap ? copy.leadPhone : copy.leadComputer}</p>
            {failed ? (
              <ErrorState title={copy.failed} onRetry={load} />
            ) : path ? (
              <>
                {/* Keyed so a new link does not inherit the old one's "copied" mark. */}
                <div className="cal-link">
                  <TripLinkRow key={path} url={calendarUrlLabel(path)} onCopy={copyLink} />
                </div>
                <div className="cal-foot">
                  <span>{copy.who}</span>
                  <button type="button" className="set-edit" onClick={() => setConfirming(true)}>
                    {copy.replace}
                  </button>
                </div>
              </>
            ) : (
              <LoadingState />
            )}
            {oneTap ? (
              <FormActions
                primary={{
                  label: copy.add,
                  disabled: !path,
                  onClick: () => path && window.location.assign(calendarSubscribeUrl(path)),
                }}
                secondary={{ label: copy.close, onClick: close }}
              />
            ) : (
              <div className="form-actions">
                <button type="button" className="fa-secondary" onClick={close}>
                  {copy.close}
                </button>
              </div>
            )}
          </>
        )}
      </Modal>
      {confirming && (
        <ConfirmDialog
          tone="neutral"
          title={copy.replaceTitle}
          body={copy.replaceBody}
          confirmLabel={copy.replace}
          onConfirm={() => {
            setConfirming(false);
            void replace();
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
