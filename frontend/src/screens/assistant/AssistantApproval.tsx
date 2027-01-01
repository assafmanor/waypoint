import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { ApprovalField, ApprovalItem, ApprovalView } from '@waypoint/shared';
import { assistantCopy } from '../../i18n/he-assistant';
import {
  answerApproval,
  fetchApproval,
  isApprovalGoneError,
  isApprovalRefusedError,
  type ApprovalAnswer,
} from '../../lib/approval-api';
import {
  approvalTarget,
  fieldLabel,
  showValue,
  whenLabel,
  type ShownValue,
} from '../../lib/approval-view';
import { agoLabel } from '../../lib/duration';
import { saveIntent } from '../../lib/intent';
import { useIsOffline } from '../../lib/outbox';
import { getNow } from '../../lib/useClock';
import { observeVisibility } from '../../lib/visibility';
import { useActiveTripId } from '../../state/active-trip-id';
import { useAuth } from '../../state/auth-state';
import { EmptyState, ErrorState, LoadingState, StatusBanner } from '../../ui/feedback';
import { Icon } from '../../ui/Icon';
import { FormActions } from '../../ui/primitives/FormActions';
import { FormError } from '../../ui/primitives/FormError';
import { AssistantScreen } from './AssistantScreen';
import './approval.css';

const copy = assistantCopy.approval;
const SAVING_RECHECK_MS = 2000;

type State = { step: 'loading' | 'failed' | 'gone' } | { step: 'ready'; view: ApprovalView };

/** `/assistant/approve/:approvalId`: one waiting change, opened from the assistant's link, a
 *  notification or the updates page. */
export default function AssistantApproval() {
  const { approvalId = '' } = useParams();
  const offline = useIsOffline();
  const [state, setState] = useState<State>({ step: 'loading' });
  const [justAnswered, setJustAnswered] = useState(false);

  const load = useCallback(
    () =>
      fetchApproval(approvalId).then(
        (view) => setState({ step: 'ready', view }),
        (err: unknown) => {
          const step = isApprovalGoneError(err) ? 'gone' : 'failed';
          // A failed re-read must not take away what is already on screen.
          setState((was) => (step === 'failed' && was.step === 'ready' ? was : { step }));
        },
      ),
    [approvalId],
  );
  useEffect(() => {
    if (!offline) void load();
  }, [load, offline]);

  const pending = state.step === 'ready' && state.view.status === 'pending';
  // The assistant's own box can answer the same request while this page waits behind it.
  useEffect(() => {
    if (!pending) return;
    return observeVisibility({ onResume: () => void load() });
  }, [pending, load]);

  const saving = state.step === 'ready' && state.view.status === 'saving';
  useEffect(() => {
    if (!saving) return;
    const timer = setInterval(() => void load(), SAVING_RECHECK_MS);
    return () => clearInterval(timer);
  }, [saving, load]);

  const view = state.step === 'ready' ? state.view : null;
  return (
    <AssistantScreen title={copy.title} sub={view && <bdi>{view.tripName}</bdi>}>
      {state.step !== 'ready' && offline ? (
        <EmptyState icon={<Icon name="offline" />} title={copy.offline} body={copy.offlineBody} />
      ) : (
        <>
          {state.step === 'loading' && <LoadingState />}
          {state.step === 'failed' && (
            <ErrorState
              title={copy.loadFailed}
              body={copy.loadFailedBody}
              onRetry={() => {
                setState({ step: 'loading' });
                void load();
              }}
            />
          )}
          {state.step === 'gone' && <Gone />}
        </>
      )}
      {view &&
        (pending ? (
          <Question
            view={view}
            offline={offline}
            onAnswered={(next) => {
              setJustAnswered(true);
              setState({ step: 'ready', view: next });
            }}
            onGone={() => setState({ step: 'gone' })}
          />
        ) : (
          <Answered view={view} justAnswered={justAnswered} />
        ))}
    </AssistantScreen>
  );
}

const ASK = { create: 'create', delete: 'delete' } as const;
/** The words for one item, or for several at once. */
const wordsFor = ({ items }: ApprovalView) =>
  items.length > 1 ? 'many' : (ASK[items[0].action as keyof typeof ASK] ?? 'update');

function Question({
  view,
  offline,
  onAnswered,
  onGone,
}: {
  view: ApprovalView;
  offline: boolean;
  onAnswered: (view: ApprovalView) => void;
  onGone: () => void;
}) {
  const [sending, setSending] = useState<ApprovalAnswer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const words = wordsFor(view);
  const now = getNow();

  const send = async (answer: ApprovalAnswer) => {
    setSending(answer);
    setFailed(null);
    try {
      onAnswered(await answerApproval(view.id, answer));
    } catch (err) {
      if (isApprovalGoneError(err)) return onGone();
      const now = await fetchApproval(view.id).catch(() => null);
      if (now && now.status !== 'pending') return onAnswered(now);
      const unchanged = now && isApprovalRefusedError(err);
      setFailed(unchanged ? copy.notSaved.retry : copy.failed);
      setSending(null);
    }
  };

  return (
    <div className="appr">
      <h2 className="appr-ask">
        {words === 'many' ? copy.ask.many(view.items.length) : copy.ask[words]}
      </h2>
      {view.items.map((item) => (
        <ItemCard key={`${item.entityType}:${item.entityId}`} item={item} />
      ))}
      <p className="appr-when">
        {copy.requested(view.assistantName, whenLabel(view.requestedAt, now))}{' '}
        {copy.until(whenLabel(view.expiresAt, now))}
      </p>
      {offline && <StatusBanner tone="offline">{copy.offlineAsk}</StatusBanner>}
      <FormError>{failed}</FormError>
      <FormActions
        primary={{
          label: copy.yes[words],
          onClick: () => void send('approve'),
          disabled: offline || sending !== null,
          busy: sending === 'approve',
        }}
        secondary={{
          label: copy.no[words],
          onClick: () => void send('decline'),
          disabled: offline || sending !== null,
        }}
      />
    </div>
  );
}

function ItemHead({ item, tag }: { item: ApprovalItem; tag?: string }) {
  return (
    <div className="appr-head">
      <h3 dir="auto">{item.title}</h3>
      {tag && <span className="tag-soft">{tag}</span>}
      {item.hard && (
        <span className="tag-hard">
          <Icon name="lock" /> {copy.values.kind.hard}
        </span>
      )}
    </div>
  );
}

function ItemCard({ item }: { item: ApprovalItem }) {
  const { action, bookingType: type } = item;
  const changes = action !== 'create' && action !== 'delete';
  const tag = action === 'create' ? copy.added : action === 'delete' ? copy.deleted : undefined;
  return (
    <section className="set-card appr-item">
      <ItemHead item={item} tag={tag} />
      {changes ? (
        item.fields.map((field) => <Compare key={field.field} item={item} field={field} />)
      ) : (
        <dl className="appr-facts">
          {item.fields.map((field) => (
            <Fact
              key={field.field}
              label={fieldLabel(item, field.field)}
              value={showValue(item, field, action === 'create' ? field.after : field.before)}
            />
          ))}
        </dl>
      )}
      {type && (
        <p className="appr-outside">
          {action === 'create'
            ? copy.outside.create
            : action === 'delete'
              ? copy.outside.delete(copy.supplierTo[type])
              : copy.outside.update(copy.supplier[type])}
        </p>
      )}
    </section>
  );
}

/** Longer than this and two columns would break the words into slivers. */
const SIDE_BY_SIDE_MAX = 16;

function Compare({ item, field }: { item: ApprovalItem; field: ApprovalField }) {
  const before = showValue(item, field, field.before);
  const after = showValue(item, field, field.after);
  // One day for both is said once, above them.
  const day = before.day && before.day === after.day ? before.day : undefined;
  const wide = [before, after].some((value) => value.text.length > SIDE_BY_SIDE_MAX);
  const timed = field.format !== 'text';
  return (
    <div className="appr-field">
      <div className="appr-label">
        {fieldLabel(item, field.field)}
        {day && ` · ${day}`}
      </div>
      <div className={wide ? 'appr-pair is-wide' : 'appr-pair'}>
        <Side label={copy.before} value={before} hideDay={!!day} />
        <Side label={copy.after} value={after} hideDay={!!day} next={timed ? 'time' : 'text'} />
      </div>
    </div>
  );
}

function Side({
  label,
  value,
  hideDay,
  next,
}: {
  label: string;
  value: ShownValue;
  hideDay: boolean;
  next?: 'time' | 'text';
}) {
  return (
    <div className="appr-side" data-next={next}>
      <span>{label}</span>
      {value.day && !hideDay && <small>{value.day}</small>}
      <b className={value.clock ? 'is-clock' : undefined} dir="auto">
        {value.text}
      </b>
    </div>
  );
}

function Fact({ label, value, hint }: { label: string; value: ShownValue; hint?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {value.day && `${value.day} · `}
        <bdi className={value.clock ? 'is-clock' : undefined}>{value.text}</bdi>
        {hint && <small>{hint}</small>}
      </dd>
    </div>
  );
}

/** A request that can no longer be answered: what happened, and the next step. */
function Answered({ view, justAnswered }: { view: ApprovalView; justAnswered: boolean }) {
  const navigate = useNavigate();
  const { setTripId } = useActiveTripId();
  const now = getNow();
  const target =
    view.status === 'approved' || view.status === 'stale'
      ? approvalTarget(view)
      : { to: '/', label: copy.toTrip };
  const action = {
    label: target.label,
    onClick: () => {
      setTripId(view.tripId);
      navigate(target.to);
    },
  };

  switch (view.status) {
    case 'approved':
      return (
        <>
          <EmptyState
            icon={<Icon name="check" />}
            title={justAnswered ? copy.approved.now : copy.approved.before}
            body={copy.approvedBody(whenLabel(view.answeredAt ?? view.requestedAt, now))}
            action={action}
          />
          <Outcome title={copy.approvedList} items={view.items} />
        </>
      );
    case 'saving':
      return <LoadingState label={copy.saving} />;
    case 'not_saved': {
      const saved = view.items.filter((item) => item.saved);
      return (
        <>
          <EmptyState
            icon={<Icon name="warn" />}
            title={saved.length > 0 ? copy.notSaved.some : copy.notSaved.all}
            body={
              saved.length > 0
                ? copy.notSaved.someBody(saved.length, view.items.length)
                : copy.notSaved.allBody
            }
            action={action}
          />
          <Outcome title={copy.notSaved.list} items={view.items.filter((item) => !item.saved)} />
          {saved.length > 0 && <Outcome title={copy.notSaved.savedList} items={saved} />}
        </>
      );
    }
    case 'stale':
      return (
        <>
          <EmptyState
            icon={<Icon name="swap" />}
            title={copy.stale}
            body={copy.staleBody}
            action={action}
          />
          {view.items
            .filter((item) => item.changedSince)
            .map((item) => (
              <StaleItem key={`${item.entityType}:${item.entityId}`} item={item} now={now} />
            ))}
        </>
      );
    case 'declined':
      return (
        <EmptyState
          icon={<Icon name="close" />}
          title={copy.declined}
          body={copy.declinedBody}
          action={action}
        />
      );
    case 'cancelled':
      return (
        <EmptyState
          icon={<Icon name="link" />}
          title={copy.cancelled}
          body={copy.cancelledBody}
          action={action}
        />
      );
    default:
      return (
        <EmptyState
          icon={<Icon name="clock" />}
          title={copy.expired}
          body={copy.expiredBody}
          action={action}
        />
      );
  }
}

/** What an approval did, or did not do, to each item. */
function Outcome({ title, items }: { title: string; items: ApprovalItem[] }) {
  return (
    <>
      <div className="set-sec-title">{title}</div>
      {items.map((item) => (
        <section key={`${item.entityType}:${item.entityId}`} className="set-card appr-item">
          <ItemHead item={item} tag={item.action === 'delete' ? copy.wasDeleted : undefined} />
          {item.action !== 'delete' && (
            <dl className="appr-facts">
              {item.fields.map((field) => (
                <Fact
                  key={field.field}
                  label={fieldLabel(item, field.field)}
                  value={showValue(item, field, field.after)}
                />
              ))}
            </dl>
          )}
        </section>
      ))}
    </>
  );
}

function StaleItem({ item, now }: { item: ApprovalItem; now: number }) {
  const { by, at, deleted } = item.changedSince!;
  const who = copy.changedBy(by, agoLabel(at, now));
  return (
    <section className="set-card appr-item">
      <ItemHead item={item} />
      {deleted ? (
        <p className="appr-outside">
          {copy.staleDeleted} · {who}
        </p>
      ) : (
        <>
          {item.fields.map((field) => (
            <dl key={field.field} className="appr-facts">
              <div className="appr-label">{fieldLabel(item, field.field)}</div>
              <Fact label={copy.staleBefore} value={showValue(item, field, field.before)} />
              {field.now !== undefined && (
                <Fact label={copy.staleNow} value={showValue(item, field, field.now)} />
              )}
              {item.action !== 'delete' && (
                <Fact label={copy.staleAfter} value={showValue(item, field, field.after)} />
              )}
            </dl>
          ))}
          <p className="appr-outside">{copy.staleBy(who)}</p>
        </>
      )}
    </section>
  );
}

/** Someone else's request and one that never existed look the same, naming no one. */
function Gone() {
  const { me, login, logout } = useAuth();
  const { pathname } = useLocation();
  const switchAccount = async () => {
    await logout();
    // Saved here, because `AuthGate` may not have run yet when the browser leaves for Google.
    saveIntent(pathname);
    login({ chooseAccount: true });
  };
  return (
    <EmptyState
      icon={<Icon name="lock" />}
      title={copy.gone}
      body={
        <>
          {copy.goneBody}
          {me && (
            <>
              <br />
              {copy.signedInAs} <bdi>{me.user.email}</bdi>
            </>
          )}
        </>
      }
      action={{ label: copy.switchAccount, onClick: () => void switchAccount() }}
    />
  );
}
