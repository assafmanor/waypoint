// Per-document manage sheet (ADR-0052 §2/§3, trimmed by the 2026-07-18 amendment):
// the "⋯" a document row carries offers exactly Edit · Delete. Edit is one sheet
// that renames and changes the type together; delete is guarded (an encrypted
// document is irreversible). Each action calls the backend PATCH/DELETE; the live
// list updates from the WS self-echo (ADR-0058), so no callback is needed.
import { useEffect, useId, useState } from 'react';
import { DOCUMENT_TYPE, type DocumentSummary, type DocumentType } from '@waypoint/shared';
import { Sheet } from './Sheet';
import { DocumentTypePills } from './DocumentTypePills';
import { RowManageSheet } from './domain';
import { HostNotes, useHostNoteCount } from './HostNotes';
import { HostTasks } from './HostTasks';
import { Icon } from './Icon';
import { Field } from './primitives/Field';
import { FormActions } from './primitives/FormActions';
import { ConfirmDialog } from './primitives/ConfirmDialog';
import { deleteDocument, fetchDocumentNumber, updateDocument } from '../lib/api';
import { useTrip } from '../state/trip-state';
import { PassportFields, type PassportValues } from './PassportFields';
import { useToast } from './Toast';
import { CONTROL_ICON } from '../constants';
import { t } from '../i18n/he';

type Mode = 'menu' | 'edit' | 'delete';

/** `null` when it has none, `undefined` until it is known, which offline it may never be. */
function useDocumentNumber(tripId: string, doc: DocumentSummary): string | null | undefined {
  const [number, setNumber] = useState<string | null | undefined>(doc.hasNumber ? undefined : null);
  useEffect(() => {
    if (!doc.hasNumber) return;
    let gone = false;
    fetchDocumentNumber(tripId, doc.id, doc.updatedAt).then(
      (found) => !gone && setNumber(found),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [tripId, doc.id, doc.hasNumber, doc.updatedAt]);
  return number;
}

export function DocumentManageSheet({
  tripId,
  doc,
  frozen = false,
  onClose,
}: {
  tripId: string;
  doc: DocumentSummary;
  /** **A finished trip** (ADR-0239 §4): the sheet stays, because it is where the document's
   *  notes and tasks are read, and loses every verb that writes. */
  frozen?: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const nameId = useId();
  const noteCount = useHostNoteCount('document', doc.id);
  const [mode, setMode] = useState<Mode>('menu');
  const [title, setTitle] = useState(doc.title);
  const [type, setType] = useState<DocumentType>(doc.type);
  const [busy, setBusy] = useState(false);
  const { trip } = useTrip();
  const number = useDocumentNumber(tripId, doc);
  /** What was typed over the saved details, so a number that arrives late can't undo it. */
  const [edited, setEdited] = useState<Partial<PassportValues>>({});
  const passport = { number: number ?? '', expiresOn: doc.expiresOn ?? '', ...edited };

  const copyNumber = async () => {
    try {
      await navigator.clipboard.writeText(number ?? '');
      toast(CONTROL_ICON.clipboard, t.docs.passport.copied);
    } catch {
      toast(CONTROL_ICON.warn, t.docs.manage.failed);
    }
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch {
      setBusy(false);
      toast(CONTROL_ICON.warn, t.docs.manage.failed);
    }
  };

  const save = () =>
    run(async () => {
      await updateDocument(tripId, doc.id, {
        title: title.trim() || doc.title,
        type,
        // Another type has nowhere to show these, so they go with the passport.
        ...(type === DOCUMENT_TYPE.PASSPORT ? edited : { number: '', expiresOn: '' }),
      });
      toast(CONTROL_ICON.done, t.docs.manage.saved);
      onClose();
    });

  const remove = () =>
    run(async () => {
      await deleteDocument(tripId, doc.id);
      toast(CONTROL_ICON.done, t.docs.manage.deleted);
      onClose();
    });

  if (mode === 'menu') {
    return (
      <RowManageSheet
        title={doc.title}
        // Naming the type matters most here: deleting an encrypted document is
        // irreversible, and the sheet used to say nothing at all about what it
        // was about to destroy (ADR-0138 §3).
        subject={t.docs.type[doc.type]}
        onClose={onClose}
        actions={
          frozen
            ? []
            : [
                {
                  label: t.docs.manage.edit,
                  icon: CONTROL_ICON.edit,
                  onSelect: () => setMode('edit'),
                },
                {
                  label: t.docs.manage.delete,
                  icon: CONTROL_ICON.trash,
                  danger: true,
                  onSelect: () => setMode('delete'),
                },
              ]
        }
      >
        {doc.type === DOCUMENT_TYPE.PASSPORT && number && (
          <button
            type="button"
            className="pp-number"
            onClick={() => void copyNumber()}
            aria-label={`${t.docs.passport.copyNumber} ${number}`}
          >
            <span>{t.docs.passport.number}</span>
            <bdi>{number}</bdi>
            <Icon name="clipboard" />
          </button>
        )}
        {/* **This sheet is the document's note surface** (ADR-0153 §8). A document's other
            surface is the viewer, whose body is a pinch-zoom image in a card that clips —
            so the notes would compete with the bytes you opened it to read, and the room
            for the section is here, where the document is already described in words. */}
        <HostTasks host={{ kind: 'document', id: doc.id, name: doc.title }} frozen={frozen} />
        <HostNotes host={{ kind: 'document', id: doc.id, name: doc.title }} frozen={frozen} />
      </RowManageSheet>
    );
  }

  // The delete guard rides the ONE confirm dialog (ADR-0079), which is where the cascade's
  // sentence lives too — this was the last hand-rolled `.sheet-title`/`.sheet-body`/`.bs-actions`
  // prompt of the family that ADR folded, and adding the note line to it would have been a
  // second copy of the line rather than a second consumer of the slot. What the fold costs
  // is the in-button spinner; the guard against a double press moved into the handler, and
  // every other delete confirm in the app already closes without one.
  if (mode === 'delete') {
    return (
      <ConfirmDialog
        tone="danger"
        icon={<Icon name="trash" />}
        title={t.docs.manage.deleteTitle}
        body={t.docs.manage.deleteBody}
        consequence={
          noteCount > 0 ? (
            <>
              <Icon name="clipboard" /> {t.notes.hostDelete(noteCount)}
            </>
          ) : undefined
        }
        confirmLabel={t.docs.manage.deleteConfirm}
        cancelLabel={t.docs.manage.cancel}
        onConfirm={() => {
          if (!busy) void remove();
        }}
        onCancel={() => setMode('menu')}
      />
    );
  }

  return (
    <Sheet ariaLabel={t.docs.manage.actions} onClose={onClose}>
      <div className="doc-manage">
        {mode === 'edit' && (
          <div className="booking-sheet">
            <Field label={t.docs.manage.nameField} htmlFor={nameId}>
              <input
                id={nameId}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoFocus
              />
            </Field>
            <Field label={t.docs.upload.typeLabel}>
              <DocumentTypePills value={type} onChange={setType} disabled={busy} />
            </Field>
            {type === DOCUMENT_TYPE.PASSPORT && (
              <PassportFields
                value={passport}
                onChange={setEdited}
                tripEnd={trip.endDate}
                numberOff={number === undefined}
              />
            )}
            <FormActions
              primary={{ label: t.docs.manage.save, onClick: save, busy }}
              secondary={{ label: t.docs.manage.cancel, onClick: () => setMode('menu') }}
            />
          </div>
        )}
      </div>
    </Sheet>
  );
}
