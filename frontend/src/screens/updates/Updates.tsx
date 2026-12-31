// The updates page (ADR-0245): what waits for your yes, then the group's week, one line per
// burst of edits. One page for every trip, so each trip's changes sit under its own name, and
// the trip you came from is first.
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  CHANGE_ACTION,
  ERROR_CODE,
  type ApprovalView,
  type UpdateItem,
  type UpdateLine,
} from '@waypoint/shared';
import { CONTROL_ICON } from '../../constants';
import { assistantCopy } from '../../i18n/he-assistant';
import { ApiError, isHardEventConfirmError, undoAssistantRequest } from '../../lib/api';
import { agoLabel } from '../../lib/duration';
import { useIsOffline } from '../../lib/outbox';
import {
  calendarDaysBetween,
  formatDayDate,
  formatDayTime,
  formatTime,
  relativeDay,
  todayInTz,
} from '../../lib/time';
import { lineText, movedFromTo, rowText, type UpdateGroup } from '../../lib/update-text';
import { updateTarget } from '../../lib/update-target';
import { shortTitleText } from '../../lib/route-title';
import { useClock } from '../../lib/useClock';
import { useActiveTripId } from '../../state/active-trip-id';
import { SETTINGS_FROM, SETTINGS_FROM_PARAM } from '../../state/nav-state';
import { useUpdates } from '../../state/updates';
import { EmptyState, ErrorState, LoadingState, StatusBanner } from '../../ui/feedback';
import { Icon } from '../../ui/Icon';
import { NavArrow } from '../../ui/NavArrow';
import { Avatar } from '../../ui/primitives/Avatar';
import { ConfirmDialog } from '../../ui/primitives/ConfirmDialog';
import { useToast } from '../../ui/Toast';
import { AssistantScreen } from '../assistant/AssistantScreen';
import { UpdateBy, UpdatePreview } from './UpdatePreview';
import './updates.css';

const copy = assistantCopy.updates;
/** The reader's own clock: these say when a person did something, not when a plan is. */
const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** How much a trip you did not come from, and one kind in an opened line, show before "more". */
const OTHER_TRIP_LINES = 3;
const GROUP_ITEMS = 5;

interface Preview {
  line: UpdateLine;
  item: UpdateItem;
}

export default function Updates() {
  const { updates, failed, refresh, markSeen } = useUpdates();
  const offline = useIsOffline();
  const now = useClock();
  const today = todayInTz(DEVICE_ZONE, now);
  const [asking, setAsking] = useState<UpdateLine | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const toast = useToast();
  const navigate = useNavigate();
  const { tripId: activeTripId, setTripId } = useActiveTripId();
  const [params] = useSearchParams();
  const cameFromTrips = params.get(SETTINGS_FROM_PARAM) === SETTINGS_FROM.TRIPS;
  useEffect(markSeen, [markSeen]);

  const undo = async (line: UpdateLine, confirm: boolean) => {
    const { requestId } = line.assistant!;
    setUndoing(requestId);
    try {
      await undoAssistantRequest(line.trip.id, requestId, confirm);
      toast(CONTROL_ICON.done, copy.undoneToast);
    } catch (err) {
      // The list was read a while ago, and what it covers may be a commitment by now.
      if (isHardEventConfirmError(err)) setAsking(line);
      else {
        const changed =
          err instanceof ApiError && err.code === ERROR_CODE.ASSISTANT_UNDO_UNAVAILABLE;
        toast(CONTROL_ICON.warn, changed ? copy.undoChangedToast : copy.undoFailedToast);
      }
    }
    await refresh();
    setUndoing(null);
  };

  const open = (line: UpdateLine, to: string) => {
    if (line.trip.id !== activeTripId) setTripId(line.trip.id);
    navigate(to, { replace: true });
  };

  if (!updates) {
    return (
      <AssistantScreen title={copy.title}>
        {failed ? (
          <ErrorState
            title={copy.failedTitle}
            body={copy.failedBody}
            onRetry={() => void refresh()}
            retryLabel={copy.retry}
          />
        ) : (
          <LoadingState />
        )}
      </AssistantScreen>
    );
  }

  const { waiting, lines } = updates;
  const cannotAct = offline || failed;
  const trips = byTrip(lines, cameFromTrips ? null : activeTripId);

  return (
    <AssistantScreen title={copy.title}>
      {cannotAct && (
        <div className="upd-offline">
          <StatusBanner>{copy.offline}</StatusBanner>
        </div>
      )}
      {waiting.length > 0 && (
        <section className="upd-waiting">
          <h2 className="set-sec-title">{copy.waiting}</h2>
          <ul className="set-card upd-list">
            {waiting.map((approval) => (
              <WaitingRow
                key={approval.id}
                approval={approval}
                disabled={cannotAct}
                onCheck={() => navigate(`/assistant/approve/${approval.id}`)}
              />
            ))}
          </ul>
          <p className="set-hint-block">{copy.waitingHint}</p>
        </section>
      )}
      {trips.map(({ trip, lines: tripLines }) => (
        <TripSection
          key={trip.id}
          name={trip.name}
          lines={tripLines}
          isFolded={trips.length > 1 && (cameFromTrips || trip.id !== activeTripId)}
          renderLine={(line) => (
            <LineRow
              key={line.id}
              line={line}
              today={today}
              when={whenOf(line.at, today, now.getTime())}
              undoDisabled={cannotAct || undoing !== null}
              onUndo={() =>
                line.assistant?.undo === 'needs_confirm' ? setAsking(line) : void undo(line, false)
              }
              onPreview={(item) => setPreview({ line, item })}
            />
          )}
        />
      ))}
      {lines.length > 0 ? (
        <p className="set-hint-block">{copy.week}</p>
      ) : (
        waiting.length === 0 && (
          <EmptyState icon={<Icon name="bell" />} title={copy.emptyTitle} body={copy.emptyBody} />
        )
      )}
      {preview && (
        <UpdatePreview
          {...preview}
          today={today}
          when={whenOf(preview.line.at, today, now.getTime())}
          onOpen={(to) => open(preview.line, to)}
          onClose={() => setPreview(null)}
        />
      )}
      {asking && (
        <ConfirmDialog
          tone="hard"
          title={copy.confirm.title}
          icon={<Icon name={CONTROL_ICON.lock} />}
          body={`${undoBody(asking, today)} ${copy.confirm.outside}`}
          confirmLabel={copy.confirm.ok}
          cancelLabel={copy.confirm.cancel}
          onConfirm={() => {
            setAsking(null);
            void undo(asking, true);
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </AssistantScreen>
  );
}

/** `לפני 5 דקות`, `אתמול 14:20`, `29.12 14:20`. */
function whenOf(at: string, today: string, nowMs: number): string {
  const day = todayInTz(DEVICE_ZONE, new Date(at));
  const delta = calendarDaysBetween(today, day);
  if (delta === 0) return agoLabel(at, nowMs);
  return `${delta === -1 ? relativeDay(delta) : formatDayDate(day)} ${formatTime(at, DEVICE_ZONE)}`;
}

/** The lines come newest first, and so do the trips, after the one you came from. */
function byTrip(lines: UpdateLine[], firstId: string | null) {
  const trips = new Map<string, { trip: UpdateLine['trip']; lines: UpdateLine[] }>();
  for (const line of lines) {
    const held = trips.get(line.trip.id);
    if (held) held.lines.push(line);
    else trips.set(line.trip.id, { trip: line.trip, lines: [line] });
  }
  return [...trips.values()].sort(
    (a, b) => Number(b.trip.id === firstId) - Number(a.trip.id === firstId),
  );
}

function undoBody({ items }: UpdateLine, today: string): string {
  const move = items.length === 1 ? movedFromTo(items[0], today) : null;
  return move
    ? copy.confirm.back(shortTitleText(items[0].title), move.to, move.from)
    : copy.confirm.whole;
}

/** The verb leads, so a deletion never reads as an edit, even when a long title is cut. */
function waitingWhat(items: ApprovalView['items']): string {
  const byVerb = new Map<string, string[]>();
  for (const { action, title } of items) {
    const verb =
      action === CHANGE_ACTION.CREATE || action === CHANGE_ACTION.DELETE
        ? copy.waitingTo[action]
        : copy.waitingTo.update;
    byVerb.set(verb, [...(byVerb.get(verb) ?? []), title]);
  }
  return [...byVerb].map(([verb, titles]) => `${verb}: ${titles.join(', ')}`).join(' · ');
}

function WaitingRow({
  approval,
  disabled,
  onCheck,
}: {
  approval: ApprovalView;
  disabled: boolean;
  onCheck: () => void;
}) {
  const what = waitingWhat(approval.items);
  return (
    <li className="upd-item">
      <span className="upd-line">
        <span className="upd-what">{what}</span>
        <span className="upd-meta">
          {copy.waitingBy} <bdi>{approval.assistantName}</bdi> · {approval.tripName}
        </span>
        <span className="upd-meta">
          {copy.waitingUntil(formatDayTime(approval.expiresAt, DEVICE_ZONE))}
        </span>
      </span>
      <button
        type="button"
        className="upd-go"
        disabled={disabled}
        onClick={onCheck}
        aria-label={copy.checkLabel(what)}
      >
        {copy.check}
      </button>
    </li>
  );
}

function TripSection({
  name,
  lines,
  isFolded,
  renderLine,
}: {
  name: string;
  lines: UpdateLine[];
  isFolded: boolean;
  renderLine: (line: UpdateLine) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = isFolded && !showAll ? lines.slice(0, OTHER_TRIP_LINES) : lines;
  const hidden = lines.length - shown.length;
  return (
    <section>
      <h2 className="upd-trip">
        <bdi>{name}</bdi>
      </h2>
      <ul className="set-card upd-list">
        {shown.map(renderLine)}
        {hidden > 0 && (
          <li className="upd-item">
            <button
              type="button"
              className="upd-more"
              onClick={() => setShowAll(true)}
              aria-label={copy.moreLabel(hidden, name)}
            >
              {copy.more(hidden)}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

function LineRow({
  line,
  today,
  when,
  undoDisabled,
  onUndo,
  onPreview,
}: {
  line: UpdateLine;
  today: string;
  when: string;
  undoDisabled: boolean;
  onUndo: () => void;
  onPreview: (item: UpdateItem) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { actor, assistant, items } = line;
  const { text, groups } = lineText(line, today);
  const undone = assistant?.undo === 'undone';
  const only = items.length === 1 && hasPreview(items[0]) ? items[0] : null;

  const body = (
    <>
      <Avatar person={actor} size="inherit" className="upd-av" />
      <span className="upd-line">
        <span className={'upd-what' + (undone ? ' is-undone' : '')}>{text}</span>
        <span className="upd-meta">
          <UpdateBy line={line} when={when} />
          {undone && ` · ${copy.undone}`}
          {assistant?.undo === 'changed' && ` · ${copy.changedSince}`}
        </span>
      </span>
    </>
  );
  const canUndo = assistant?.undo === 'ready' || assistant?.undo === 'needs_confirm';

  return (
    <li className={'upd-item' + (expanded ? ' is-open' : '')}>
      {groups.length > 0 ? (
        <button
          type="button"
          className="upd-row"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {body}
          <span className="upd-caret">
            <Icon name="caret" />
          </span>
        </button>
      ) : only ? (
        <button
          type="button"
          className="upd-row"
          aria-haspopup="dialog"
          onClick={() => onPreview(only)}
        >
          {body}
          <NavArrow />
        </button>
      ) : (
        <div className="upd-row">{body}</div>
      )}
      {canUndo && (
        <button
          type="button"
          className="set-edit"
          disabled={undoDisabled}
          onClick={onUndo}
          aria-label={copy.undoLabel(text)}
        >
          {copy.undo}
        </button>
      )}
      {expanded && (
        <div className="upd-sub">
          {groups.map((group, i) => (
            <GroupRows key={i} group={group} today={today} onPreview={onPreview} />
          ))}
        </div>
      )}
    </li>
  );
}

const hasPreview = (item: UpdateItem) => item.facts.length > 0 || updateTarget(item) !== null;

function GroupRows({
  group,
  today,
  onPreview,
}: {
  group: UpdateGroup;
  today: string;
  onPreview: (item: UpdateItem) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? group.items : group.items.slice(0, GROUP_ITEMS);
  const hidden = group.items.length - shown.length;
  return (
    <>
      {group.title && <h3 className="upd-group">{group.title}</h3>}
      {shown.length > 0 && (
        <ul className="upd-subs">
          {shown.map((item) => {
            const { name, note } = rowText(item, today);
            const words = (
              <>
                <bdi className="upd-name">{name}</bdi>
                {note && <span className="upd-note">{note}</span>}
              </>
            );
            return (
              <li key={`${item.entityType}:${item.entityId}`}>
                {hasPreview(item) ? (
                  <button
                    type="button"
                    className="upd-subrow"
                    aria-haspopup="dialog"
                    onClick={() => onPreview(item)}
                  >
                    {words}
                    <NavArrow />
                  </button>
                ) : (
                  <span className="upd-subrow">{words}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <button type="button" className="upd-more" onClick={() => setShowAll(true)}>
          {copy.more(hidden)}
        </button>
      )}
    </>
  );
}
