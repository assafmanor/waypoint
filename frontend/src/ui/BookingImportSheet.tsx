// One confirmation read into bookings, checked by the person before anything is saved
// (ADR-0247). The server only proposes: what is added here goes through the same writes as a
// booking typed by hand.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BOOKING_IMPORT_KEPT_DAYS,
  BOOKING_TYPE,
  DOCUMENT_TYPE,
  ERROR_CODE,
  MAX_BOOKING_IMPORT_TEXT_LENGTH,
  titlesFromRoute,
} from '@waypoint/shared';
import { ApiError, importBooking } from '../lib/api';
import {
  foundPlaceInput,
  importedFrom,
  importedInput,
  importedProblems,
  importedTitle,
  importedWhen,
  isReadable,
  placesToSave,
  type BookingImportState,
  type ImportedBooking,
} from '../lib/booking-import';
import type { BookingSheetDraft } from '../lib/booking-draft';
import { readClipboard } from '../lib/clipboard';
import { documentFileProblem } from '../lib/document-file';
import { nightPhrase } from '../lib/hebrew';
import { generateId } from '../lib/id';
import { toJpeg, wholeImage } from '../lib/image-file';
import { queueDocumentUpload, useIsOffline, withChangeGroup } from '../lib/outbox';
import { calendarDaysBetween, formatDayDate } from '../lib/time';
import { badgeClassForBookingType } from '../lib/transitions';
import { getNow } from '../lib/useClock';
import { useUnsavedGuard } from '../lib/useUnsavedGuard';
import { useMaybeAuth } from '../state/auth-state';
import { useBackLayer } from '../state/nav-state';
import { TripWithPlaces, useTrip } from '../state/trip-state';
import { CONTROL_ICON, DOT_SEPARATOR } from '../constants';
import { t } from '../i18n/he';
import type { ImportedFormProps } from './BookingSheet';
import { ListRow } from './domain';
import { EmptyState, Skeleton } from './feedback';
import { HardLock } from './HardLock';
import { Icon } from './Icon';
import { NavArrow } from './NavArrow';
import { ConfirmDialog } from './primitives/ConfirmDialog';
import { Field } from './primitives/Field';
import { FilePicker } from './primitives/FilePicker';
import { FormActions } from './primitives/FormActions';
import { FormError } from './primitives/FormError';
import { Switch } from './primitives/Switch';
import { Sheet } from './Sheet';
import { TitleLabel } from './TitleLabel';
import { useToast } from './Toast';
import './booking-import.css';

const words = t.index.bookingImport;

/** Small print stays readable at this size, and a phone's photo becomes a few hundred KB. */
const PHOTO_EDGE_PX = 2400;

/** The way in, at the top of a new booking. Nothing where the import is switched off. */
export function BookingImportDoor({ onOpen }: { onOpen: () => void }) {
  const allowance = useMaybeAuth()?.me?.ai?.bookingImport;
  const offline = useIsOffline();
  if (!allowance) return null;
  const spent = allowance.leftToday === 0 && getNow() < Date.parse(allowance.resetsAt);
  const off = offline ? words.doorOffline : spent ? words.doorLimit : undefined;
  return (
    <button type="button" className="bi-door" onClick={onOpen} disabled={off !== undefined}>
      <Icon name="upload" />
      <span className="bi-door-main">
        <span className="bi-door-t">{words.title}</span>
        <span className="bi-door-s">{off ?? words.door}</span>
      </span>
      {off === undefined && <NavArrow />}
    </button>
  );
}

/** `none`, `cancellation`, `failed` and `limit` are the four answers with nothing to add. */
type Step = 'give' | 'paste' | 'reading' | 'review' | 'none' | 'cancellation' | 'failed' | 'limit';

const ENDS = {
  none: [words.noneTitle, words.noneBody],
  cancellation: [words.cancelledTitle, words.cancelledBody],
  failed: [words.failedTitle, words.failedBody],
  limit: [words.limitTitle, words.limitBody],
} as const;

const stepAfter = (error: unknown): Step => {
  const code = error instanceof ApiError ? error.code : undefined;
  if (code === ERROR_CODE.AI_DAILY_LIMIT) return 'limit';
  return code === ERROR_CODE.AI_UNREADABLE ? 'none' : 'failed';
};

export function BookingImportSheet({
  returning,
  renderForm,
  onManual,
  onClose,
}: {
  /** The booking that was being corrected when a place errand left for the map. */
  returning?: BookingSheetDraft;
  /** The booking form, from the sheet that owns both. */
  renderForm: (props: ImportedFormProps) => ReactNode;
  /** Back to the empty form. */
  onManual: () => void;
  onClose: () => void;
}) {
  const { trip, places, indexVerbs, attachmentVerbs } = useTrip();
  const auth = useMaybeAuth();
  const toast = useToast();
  const [step, setStep] = useState<Step>(returning ? 'review' : 'give');
  const [result, setResult] = useState<BookingImportState | undefined>(returning?.imported);
  const [returned, setReturned] = useState(returning);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const [adding, setAdding] = useState(false);

  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);

  const read = async (given: File | string) => {
    const controller = new AbortController();
    request.current = controller;
    setStep('reading');
    try {
      const sent =
        typeof given === 'string' || isReadable(given.type) ? given : await photoAsJpeg(given);
      const proposal = await importBooking(trip.id, sent, controller.signal);
      if (controller.signal.aborted) return;
      if (proposal.kind === 'booking') {
        setResult(importedFrom(proposal, typeof given === 'string' ? null : given, trip));
        setStep('review');
      } else {
        setStep(proposal.kind === 'cancellation' ? 'cancellation' : 'none');
      }
    } catch (error) {
      if (!controller.signal.aborted) setStep(stepAfter(error));
    }
    void auth?.refreshMe?.();
  };

  const pick = (picked: File) => {
    const refusal = documentFileProblem(picked);
    setProblem(refusal ?? undefined);
    if (refusal) return;
    setFile(picked);
    void read(picked);
  };

  // What was copied is shown before it is sent: a clipboard can hold something that is not
  // meant for anyone.
  const showCopied = async (copied: File | string) => {
    setProblem(undefined);
    if (typeof copied === 'string') {
      setFile(null);
      setText(copied);
    } else {
      // A phone hands over a copied photo as a PNG, which can be many times the original's size.
      const fits =
        documentFileProblem(copied) && copied.type.startsWith('image/')
          ? await photoAsJpeg(copied).catch(() => copied)
          : copied;
      const refusal = documentFileProblem(fits);
      setProblem(refusal ?? undefined);
      setFile(refusal ? null : fits);
    }
    setStep('paste');
  };

  const startOver = () => {
    request.current?.abort();
    setFile(null);
    setProblem(undefined);
    setStep('give');
  };

  const editing = result?.items.find(({ id }) => id === result.editing);
  const reviewing = step === 'review' && result !== undefined;
  useBackLayer(() => {
    if (step === 'give') onManual();
    else startOver();
    return { remainsActive: true };
  }, !reviewing);
  const { guardedClose, prompting, confirmDiscard, cancelDiscard } = useUnsavedGuard(
    reviewing && result.items.some((item) => !item.existingBookingId),
  );

  if (reviewing && editing) {
    const close = () => {
      setReturned(undefined);
      setResult({ ...result, editing: undefined });
    };
    return (
      <TripWithPlaces places={result.found}>
        {renderForm({
          draft: returned ?? editing.draft,
          baseline: editing.draft,
          imported: result,
          focus:
            !returned && importedProblems(editing, [...places, ...result.found], trip).inSchedule
              ? 'when'
              : undefined,
          onClose: close,
          onDraft: ({ imported: _imported, ...draft }) => {
            setReturned(undefined);
            setResult({
              ...result,
              editing: undefined,
              items: result.items.map((item) =>
                item.id === editing.id ? { ...item, draft } : item,
              ),
            });
          },
        })}
      </TripWithPlaces>
    );
  }

  const add = async () => {
    if (!result) return;
    const fresh = result.items.filter((item) => !item.existingBookingId);
    const known = [...places, ...result.found];
    let left = result;
    setAdding(true);
    try {
      // One action, so one pending change (ADR-0092).
      await withChangeGroup(async () => {
        const saved = new Map<string, string>();
        try {
          for (const place of placesToSave(fresh, result.found)) {
            saved.set(place.id, (await indexVerbs.resolvePlace(foundPlaceInput(place))).id);
          }
        } catch (error) {
          toast(CONTROL_ICON.warn, t.toast.writeFailed);
          throw error;
        }
        const placeId = (id?: string) => (id ? (saved.get(id) ?? id) : undefined);
        for (const item of fresh) {
          const booking = await indexVerbs.createBooking(
            importedInput(item, known, trip, placeId),
            { silent: true },
          );
          left = { ...left, items: left.items.filter(({ id }) => id !== item.id) };
          if (booking && left.file && left.attach) {
            const documentId = left.documentId ?? generateId();
            if (!left.documentId) {
              await queueDocumentUpload(
                trip.id,
                {
                  id: documentId,
                  type: titlesFromRoute(item.draft.type)
                    ? DOCUMENT_TYPE.TICKET
                    : DOCUMENT_TYPE.RESERVATION,
                  title: [words.documentTitle, booking.title].join(` ${DOT_SEPARATOR} `),
                },
                left.file,
              );
              left = { ...left, documentId };
            }
            await attachmentVerbs.attachDocument(
              { documentId, bookingId: booking.id },
              { queue: true },
            );
          }
        }
      });
      toast(CONTROL_ICON.done, words.added(fresh.length));
      onClose();
    } catch {
      // The write said what failed. What was added is off the list, so a second try adds the rest.
      setResult(left);
      setAdding(false);
    }
  };

  return (
    <>
      <Sheet ariaLabel={words.title} onClose={() => guardedClose(onClose)}>
        <div className="booking-sheet">
          {step === 'give' && (
            <>
              <Head title={words.title} />
              <FilePicker
                value={null}
                onPick={pick}
                onClear={startOver}
                accept="image/*,application/pdf"
                capture="environment"
                labels={{ upload: words.file, capture: words.camera }}
                extra={{
                  icon: 'clipboard',
                  label: words.paste,
                  onClick: () => void readClipboard(words.copiedImage).then(showCopied),
                }}
                hint={words.privacy(BOOKING_IMPORT_KEPT_DAYS)}
              />
              <FormError>{problem}</FormError>
              <FormActions secondary={{ label: words.back, onClick: onManual }} />
            </>
          )}

          {step === 'paste' && (
            <>
              <Head title={file ? words.copiedImage : words.pasteLabel} />
              {file ? (
                <FilePicker value={file} onPick={pick} onClear={startOver} accept="" />
              ) : (
                <Field error={problem} hint={text ? undefined : words.pasteHint}>
                  <textarea
                    dir="auto"
                    rows={8}
                    maxLength={MAX_BOOKING_IMPORT_TEXT_LENGTH}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onPaste={(e) => {
                      const copied = e.clipboardData.files[0];
                      if (!copied) return;
                      e.preventDefault();
                      void showCopied(copied);
                    }}
                    aria-label={words.pasteLabel}
                  />
                </Field>
              )}
              <p className="file-picker-hint">{words.privacy(BOOKING_IMPORT_KEPT_DAYS)}</p>
              <FormActions
                primary={{
                  label: words.pasteRead,
                  onClick: () => void read(file ?? text.trim()),
                  disabled: !file && !text.trim(),
                }}
                secondary={{ label: words.back, onClick: startOver }}
              />
            </>
          )}

          {step === 'reading' && (
            <>
              <Head title={words.reading} body={words.readingBody} />
              <div className="bi-gap" role="status" aria-label={words.reading}>
                {file && <FilePicker value={file} onPick={pick} onClear={startOver} accept="" />}
                <Skeleton shape="block" height={62} />
                <Skeleton shape="block" height={62} />
              </div>
              <FormActions secondary={{ label: t.common.cancel, onClick: startOver }} />
            </>
          )}

          {step in ENDS && (
            <>
              <EmptyState
                size="pane"
                icon={<Icon name="clipboard" />}
                title={ENDS[step as keyof typeof ENDS][0]}
                body={ENDS[step as keyof typeof ENDS][1]}
              />
              {step === 'limit' ? (
                <FormActions primary={{ label: words.manual, onClick: onManual }} />
              ) : (
                <FormActions
                  primary={{
                    label: words.again,
                    // The same confirmation again when the service was the problem, and another
                    // one when the confirmation was.
                    onClick: () =>
                      step === 'failed' && (file || text.trim())
                        ? void read(file ?? text.trim())
                        : startOver(),
                  }}
                  secondary={{ label: words.manual, onClick: onManual }}
                />
              )}
            </>
          )}

          {reviewing && (
            <Review
              result={result}
              onChange={setResult}
              adding={adding}
              onAdd={() => void add()}
              onCancel={() => guardedClose(onClose)}
              onStartOver={startOver}
            />
          )}
        </div>
      </Sheet>

      {prompting && (
        <ConfirmDialog
          tone="danger"
          title={t.common.discardTitle}
          body={t.common.discardBody}
          confirmLabel={t.common.discardConfirm}
          cancelLabel={t.common.discardCancel}
          onConfirm={confirmDiscard}
          onCancel={cancelDiscard}
        />
      )}
    </>
  );
}

const photoAsJpeg = async (photo: File) =>
  new File([await toJpeg(photo, wholeImage(PHOTO_EDGE_PX))], `${photo.name}.jpg`, {
    type: 'image/jpeg',
  });

function Head({ title, body }: { title: string; body?: string }) {
  return (
    <div className="bi-head">
      <h2>{title}</h2>
      {body && <p>{body}</p>}
    </div>
  );
}

function Review({
  result,
  onChange,
  adding,
  onAdd,
  onCancel,
  onStartOver,
}: {
  result: BookingImportState;
  onChange: (next: BookingImportState) => void;
  adding: boolean;
  onAdd: () => void;
  onCancel: () => void;
  onStartOver: () => void;
}) {
  const { trip, places } = useTrip();
  const known = [...places, ...result.found];
  const fresh = result.items.filter((item) => !item.existingBookingId);
  const existing = result.items.filter((item) => item.existingBookingId);
  const blocked = fresh.some((item) => importedProblems(item, known, trip).blocking);

  const drop = (id: string) => {
    const items = result.items.filter((item) => item.id !== id);
    if (items.length === 0) onStartOver();
    else onChange({ ...result, items });
  };

  if (fresh.length === 0) {
    return (
      <>
        <Head title={words.allInTrip} />
        <Rows items={existing} known={known} />
        <FormActions primary={{ label: words.close, onClick: onCancel }} />
      </>
    );
  }
  return (
    <>
      <Head
        title={existing.length ? words.foundNew(fresh.length) : words.found(fresh.length)}
        body={blocked ? words.fixFirst : words.check}
      />
      <Rows
        items={fresh}
        known={known}
        busy={adding}
        onOpen={(id) => onChange({ ...result, editing: id })}
        onDrop={drop}
      />
      {existing.length > 0 && (
        <>
          <p className="bi-sub">{words.alreadyIn}</p>
          <Rows items={existing} known={known} />
        </>
      )}
      {result.file && (
        <div className="bi-attach">
          <span>
            {words.attach}
            <small>{words.attachBody}</small>
          </span>
          <Switch
            checked={result.attach}
            onChange={(attach) => onChange({ ...result, attach })}
            ariaLabel={words.attach}
            disabled={adding}
          />
        </div>
      )}
      <FormActions
        primary={{
          label: words.add(fresh.length),
          onClick: onAdd,
          disabled: blocked,
          busy: adding,
        }}
        secondary={{ label: t.common.cancel, onClick: onCancel, disabled: adding }}
      />
    </>
  );
}

/** As the bookings screen lists them. Rows with no `onOpen` are only shown. */
function Rows({
  items,
  known,
  busy = false,
  onOpen,
  onDrop,
}: {
  items: ImportedBooking[];
  known: Parameters<typeof importedTitle>[1];
  busy?: boolean;
  onOpen?: (id: string) => void;
  onDrop?: (id: string) => void;
}) {
  const { trip } = useTrip();
  return (
    <div className="index">
      <div className="listcard">
        {items.map((item) => {
          const { draft } = item;
          const title = importedTitle(item, known);
          const when = importedWhen(item, known, trip);
          const nights =
            draft.type === BOOKING_TYPE.HOTEL && when.date && when.endDate
              ? calendarDaysBetween(when.date, when.endDate)
              : 0;
          const badge = badgeClassForBookingType(draft.type);
          const { blocking, note } = importedProblems(item, known, trip);
          return (
            <ListRow
              key={item.id}
              className={onOpen ? undefined : 'bi-had'}
              icon={draft.icon}
              badgeTone={badge === 'stay' || badge === 'trans' ? badge : undefined}
              onOpen={() => onOpen?.(item.id)}
              disabled={!onOpen || busy}
              openLabel={title}
              title={
                <span className="bk-title-txt">
                  <TitleLabel title={title} />
                </span>
              }
              meta={
                <>
                  <span className="bk-when">
                    {draft.kind === 'hard' && when.date && <HardLock />}
                    {when.date && <span className="bk-day">{formatDayDate(when.date)}</span>}
                    {when.time && (
                      <span className="bk-clock">
                        <bdi>{when.time}</bdi>
                      </span>
                    )}
                    {nights > 0 && (
                      <span className="when-dur bk-dur">
                        <bdi>{nightPhrase(nights)}</bdi>
                      </span>
                    )}
                  </span>
                  {/* A line of its own: it is the part most often misread, and beside the
                      nights it was cut off. */}
                  {draft.code && (
                    <span className="bi-code">
                      <bdi>{draft.code}</bdi>
                    </span>
                  )}
                  {onOpen && blocking && <span className="bi-note bi-missing">{blocking}</span>}
                  {onOpen && note && <span className="bi-note">{note}</span>}
                </>
              }
              right={
                onDrop && (
                  <button
                    type="button"
                    className="bi-drop"
                    onClick={() => onDrop(item.id)}
                    disabled={busy}
                    aria-label={words.drop(title)}
                  >
                    <Icon name="close" />
                  </button>
                )
              }
            />
          );
        })}
      </div>
    </div>
  );
}
