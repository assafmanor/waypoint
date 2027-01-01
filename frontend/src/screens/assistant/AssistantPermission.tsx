import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type {
  AssistantPermission as Permission,
  AssistantPermissionRequest,
  Trip,
} from '@waypoint/shared';
import { DOT_SEPARATOR } from '../../constants';
import { assistantCopy } from '../../i18n/he-assistant';
import { assistantMay, returnAddress } from '../../lib/assistant-access';
import {
  declineAssistant,
  fetchPermissionRequest,
  grantAssistant,
  isRequestGoneError,
} from '../../lib/assistant-api';
import { leaveApp } from '../../lib/leave-app';
import { useTripList } from '../../lib/useTripList';
import { useAuth } from '../../state/auth-state';
import { EmptyState, ErrorState, LoadingState } from '../../ui/feedback';
import { Icon } from '../../ui/Icon';
import { ChoiceDisclosure } from '../../ui/primitives/ChoiceDisclosure';
import { ChoiceGrid } from '../../ui/primitives/ChoiceGrid';
import { FormActions } from '../../ui/primitives/FormActions';
import { FormError } from '../../ui/primitives/FormError';
import { useFormErrors, type FieldProblem } from '../../ui/primitives/useFormErrors';
import { AssistantLink } from './AssistantLink';
import { AssistantScreen } from './AssistantScreen';
import './assistant.css';

const copy = assistantCopy.permission;

type View =
  | { step: 'loading' | 'failed' | 'gone' }
  | { step: 'asking'; request: AssistantPermissionRequest }
  | { step: 'answered'; allowed: boolean; address: string | null };

/** `/assistant/permission/:requestId`: what a new assistant may do. Sign-in lands here. */
export default function AssistantPermission() {
  const { requestId = '' } = useParams();
  const [view, setView] = useState<View>({ step: 'loading' });

  const load = useCallback(() => {
    setView({ step: 'loading' });
    return fetchPermissionRequest(requestId).then(
      (request) => setView({ step: 'asking', request }),
      (err: unknown) => setView({ step: isRequestGoneError(err) ? 'gone' : 'failed' }),
    );
  }, [requestId]);
  useEffect(() => void load(), [load]);

  const answered = (allowed: boolean, redirectUrl: string) => {
    const address = returnAddress(redirectUrl);
    // Drawn before leaving: an assistant's own app can open over this page and leave it behind.
    setView({ step: 'answered', allowed, address });
    if (address) leaveApp(address);
  };

  return (
    <AssistantScreen title={copy.title}>
      {view.step === 'loading' && <LoadingState />}
      {view.step === 'failed' && (
        <ErrorState
          title={copy.loadFailed}
          body={copy.loadFailedBody}
          onRetry={() => void load()}
        />
      )}
      {view.step === 'gone' && <EmptyState title={copy.gone} body={copy.goneBody} />}
      {view.step === 'asking' && (
        <PermissionForm
          request={view.request}
          onAnswered={answered}
          onGone={() => setView({ step: 'gone' })}
        />
      )}
      {view.step === 'answered' && (
        <EmptyState
          title={view.allowed ? copy.allowed : copy.declined}
          body={view.address ? copy.returning : copy.returnUnknown}
          action={
            view.address
              ? { label: copy.returnAction, onClick: () => leaveApp(view.address!) }
              : undefined
          }
        />
      )}
    </AssistantScreen>
  );
}

const TRIP_SCOPE = { ALL: 'all', CHOSEN: 'chosen' } as const;
type TripScope = (typeof TRIP_SCOPE)[keyof typeof TRIP_SCOPE];

const toggled = <T,>(list: T[], item: T, keep: boolean) =>
  keep ? [...list, item] : list.filter((other) => other !== item);

function PermissionForm({
  request,
  onAnswered,
  onGone,
}: {
  request: AssistantPermissionRequest;
  onAnswered: (allowed: boolean, redirectUrl: string) => void;
  onGone: () => void;
}) {
  const { me } = useAuth();
  const trips = useTripList();
  const offered = request.permissions.filter((permission) => assistantMay(me, permission));
  const [permissions, setPermissions] = useState<Permission[]>(offered);
  const [secrets, setSecrets] = useState(false);
  const [scope, setScope] = useState<TripScope>(TRIP_SCOPE.ALL);
  const [tripIds, setTripIds] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors<'permissions' | 'trips'>();
  const permissionsMark = errors.field('permissions');
  const tripsMark = errors.field('trips');
  const reads = permissions.includes('read');

  if (offered.length === 0) return <EmptyState title={copy.gone} body={copy.goneBody} />;

  const send = async (allowed: boolean, answer: () => Promise<string>) => {
    setBusy(true);
    try {
      onAnswered(allowed, await answer());
    } catch (err) {
      if (isRequestGoneError(err)) return onGone();
      errors.report([{ field: null, message: copy.failed }]);
      setBusy(false);
    }
  };

  const allow = () => {
    const problems: FieldProblem<'permissions' | 'trips'>[] = [];
    if (permissions.length === 0)
      problems.push({ field: 'permissions', message: copy.needPermission });
    if (scope === TRIP_SCOPE.CHOSEN && tripIds.length === 0)
      problems.push({ field: 'trips', message: copy.needTrip });
    if (problems.some((p) => p.field === 'trips')) setOpen(true);
    if (errors.report(problems)) return;
    const allTrips = scope === TRIP_SCOPE.ALL;
    void send(true, () =>
      grantAssistant(request.id, {
        permissions,
        allTrips,
        tripIds: allTrips ? [] : tripIds,
        secretsAllowed: reads && secrets,
        documentNamesAllowed: reads,
      }),
    );
  };

  const scopeWords = () => {
    if (scope === TRIP_SCOPE.ALL) return copy.allTrips;
    if (tripIds.length === 0) return copy.noTrips;
    return assistantCopy.connected.tripCount(tripIds.length);
  };
  const codes = reads && secrets ? copy.withSecrets : copy.withoutSecrets;
  const scopeSummary = `${scopeWords()} ${DOT_SEPARATOR} ${codes}`;

  return (
    <form
      className="asst-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        allow();
      }}
      {...errors.formProps}
    >
      <div className="asst-asker">
        <AssistantLink />
        <h2>{copy.asks(request.name)}</h2>
        <span className="set-dev-here asst-domain">
          <bdi>{request.domain ?? assistantCopy.connected.noDomain}</bdi>
        </span>
        <p className="asst-sub">{request.domain ? copy.checkName : copy.checkLocal}</p>
      </div>

      <fieldset ref={permissionsMark.ref} data-invalid={permissionsMark.error ? '' : undefined}>
        <legend className="set-sec-title">{copy.heading}</legend>
        <div className="set-card">
          {/* One thing on offer is a statement: a box that may not be unticked asks nothing. */}
          {offered.length === 1 ? (
            <div className="asst-check">
              <Icon name="check" />
              <PermissionWords permission={offered[0]} />
            </div>
          ) : (
            offered.map((permission) => (
              <CheckRow
                key={permission}
                label={copy[permission].label}
                hint={copy[permission].hint}
                checked={permissions.includes(permission)}
                onChange={(next) => setPermissions((list) => toggled(list, permission, next))}
              />
            ))
          )}
        </div>
        <FormError>{permissionsMark.error}</FormError>
      </fieldset>

      {/* The defaults are said in the closed row, so nobody agrees to something unseen. */}
      <div className="asst-scope">
        <ChoiceDisclosure
          glyph="🧳"
          label={scopeSummary}
          ariaLabel={`${copy.scope}: ${scopeSummary}`}
          open={open}
          onToggle={() => setOpen((was) => !was)}
        >
          <fieldset ref={tripsMark.ref} data-invalid={tripsMark.error ? '' : undefined}>
            {trips?.length === 0 ? (
              <div className="set-hint-block">{copy.noTripsHint}</div>
            ) : (
              <>
                <ChoiceGrid
                  options={[
                    { value: TRIP_SCOPE.ALL, icon: '', label: copy.allTrips },
                    { value: TRIP_SCOPE.CHOSEN, icon: '', label: copy.chosenTrips },
                  ]}
                  value={scope}
                  onChange={setScope}
                  ariaLabel={copy.trips}
                />
                {scope === TRIP_SCOPE.ALL ? (
                  <div className="set-hint-block">{copy.allTripsHint}</div>
                ) : (
                  <TripChoices
                    trips={trips}
                    chosen={tripIds}
                    onChange={(id, next) => setTripIds((list) => toggled(list, id, next))}
                  />
                )}
              </>
            )}
            <FormError>{tripsMark.error}</FormError>
          </fieldset>
          {offered.includes('read') && (
            <div className="set-card asst-secrets">
              <CheckRow
                label={copy.secrets.label}
                hint={copy.secrets.hint}
                checked={reads && secrets}
                disabled={!reads}
                onChange={setSecrets}
              />
            </div>
          )}
        </ChoiceDisclosure>
      </div>

      <p className="asst-foot">
        {reads ? copy.documents : copy.noDocuments} {copy.sharing}
      </p>
      <FormError>{errors.formError}</FormError>
      <FormActions
        primary={{ label: copy.allow, type: 'submit', busy }}
        secondary={{
          label: copy.cancel,
          disabled: busy,
          onClick: () => void send(false, () => declineAssistant(request.id)),
        }}
      />
      {me && (
        <p className="asst-foot">
          {copy.account} <bdi>{me.user.email}</bdi>
        </p>
      )}
    </form>
  );
}

function PermissionWords({ permission }: { permission: Permission }) {
  return (
    <span>
      <b>{copy[permission].label}</b>
      <span className="asst-sub">{copy[permission].hint}</span>
    </span>
  );
}

function TripChoices({
  trips,
  chosen,
  onChange,
}: {
  trips: Trip[] | null;
  chosen: string[];
  onChange: (id: string, next: boolean) => void;
}) {
  if (trips === null) return <LoadingState />;
  return (
    <div className="set-card asst-trips">
      {trips.map((trip) => {
        const blocked = trip.assistantsAllowed === false;
        return (
          <CheckRow
            key={trip.id}
            label={trip.name}
            hint={blocked ? copy.tripBlocked : undefined}
            checked={!blocked && chosen.includes(trip.id)}
            disabled={blocked}
            onChange={(next) => onChange(trip.id, next)}
          />
        );
      })}
    </div>
  );
}

function CheckRow({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="asst-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <b dir="auto">{label}</b>
        {hint && <span className="asst-sub">{hint}</span>}
      </span>
    </label>
  );
}
