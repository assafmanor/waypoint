// All-trips home (ADR-0033): the home base for your trips — a navigation
// list, not a dashboard (no departure board; nothing is "live" here since a
// live trip opens directly). Landing when authenticated with trips but none
// live; also reached from inside a live trip via the header switcher pill.
//
// The list is SECTIONED by date-derived status (עכשיו / בקרוב / הסתיים) so the
// hierarchy reads at a glance, and the live trip gets a prominent indigo hero
// (chrome-base color only — no board glow/pulse/now-next, so board scarcity
// still holds; ADR-0028/0033). A live trip present is also what drives the
// header back button. Design reference: mockups/all-trips-v2.html.
import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Trip } from '@waypoint/shared';
import { useAuth } from '../state/auth-state';
import { useActiveTripId } from '../state/active-trip-id';
import { NAV_DIR, useBackLayer } from '../state/nav-state';
import { beginTripHandoff } from '../lib/trip-handoff';
import { useIsOffline } from '../lib/outbox';
import { useHoldToOpen } from '../lib/useHoldToOpen';
import { useTripList } from '../lib/useTripList';
import { tripChip, type TripChip } from '../lib/active-trip';
import { daysUntilStartOnDevice, deviceToday } from '../lib/mode';
import { formatTripDates } from '../lib/time';
import { useClock } from '../lib/useClock';
import { useFailableImage } from '../lib/useFailableImage';
import { useTripMemories } from '../lib/trip-recap';
import { tripAnniversaries, tripsLifetime, type Anniversary } from '../lib/resurface';
import { autoIsolate } from '../lib/bidi';
import type { DayShot } from '../lib/day-photo';
import { DEFAULT_TRIP_ICON, GLYPH } from '../constants';
import { AssistantWayIn } from '../ui/AssistantWayIn';
import { NavArrow } from '../ui/NavArrow';
import { UpdatesBell } from '../ui/UpdatesBell';
import { t } from '../i18n/he';
import { Avatar } from '../ui/primitives/Avatar';
import { BAND_DENSITY, PhotoBand } from '../ui/domain/PhotoBand';
import { Icon } from '../ui/Icon';
import { ZeroState } from './ZeroState';

const NBSP = ' ';

// `destination` is free text; hide it when the trip name already carries it
// (e.g. name "לפה ולשם ׳26" + destination "לפה ולשם") to keep the meta lean.
const metaDestination = (trip: Trip): string | null => {
  const dest = trip.destination.trim();
  if (!dest || trip.name.includes(dest)) return null;
  return dest;
};

// Meta line: spaced middots, dates & member count in mono `dir="auto"` so the
// numeric runs render correctly in the RTL flow (design-language: mono = dates).
function TripMeta({ trip }: { trip: Trip }) {
  const dest = metaDestination(trip);
  return (
    <span className="m">
      {dest && (
        <>
          {dest}
          <span className="sep" aria-hidden="true" />
        </>
      )}
      <span className="num" dir="auto">
        {formatTripDates(trip.startDate, trip.endDate)}
      </span>
      {trip.memberCount !== undefined && (
        <>
          <span className="sep" aria-hidden="true" />
          <span className="ppl" dir="auto">
            {trip.memberCount}
          </span>
          {NBSP}
          {GLYPH.members}
        </>
      )}
    </span>
  );
}

// **A finished trip's flag slot holds its cover** (ADR-0240 §7), the way a badge holds a
// photograph (ADR-0167 §1): the same box, so the card gains no height. No cover, or one that no
// longer loads, is the flag as before.
function TripFlag({ trip, cover }: { trip: Trip; cover?: DayShot }) {
  const { src, onError } = useFailableImage(cover?.url);
  return (
    <span className="flag" data-photo={src ? '' : undefined}>
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={onError} />
      ) : (
        (trip.icon ?? DEFAULT_TRIP_ICON)
      )}
    </span>
  );
}

// **What the finished trips add up to** (ADR-0240 §7): the line that makes `הסתיים` read as a
// record rather than a menu.
function LifetimeLine({ finished }: { finished: readonly Trip[] }) {
  const life = tripsLifetime(finished);
  const copy = t.shell.allTrips;
  const parts = [copy.lifeTrips(life.trips), copy.lifeDays(life.days)];
  if (life.countries !== undefined) parts.push(copy.lifeCountries(life.countries));
  return <div className="trips-life">{parts.join(' · ')}</div>;
}

export function AllTrips({
  onOpenAccount,
  onOpenUpdates,
  onShare,
}: {
  onOpenAccount: () => void;
  onOpenUpdates: () => void;
  /** Opens the one `ShareItinerarySheet` the shell owns. This screen has no share control of
   *  its own: the way in here is a hold on the card (ADR-0033's 2026-08-30 amendment), and the
   *  visible twin that pays for the gesture is the trip header's share. */
  onShare: (trip: Trip, finished: boolean) => void;
}) {
  const navigate = useNavigate();
  const { me } = useAuth();
  const { setTripId } = useActiveTripId();
  const offline = useIsOffline();
  const now = useClock();
  // Falls back to the cached list offline — and on a link too slow to say so yet — so the
  // all-trips view (and the back route into a live trip) keeps working with no network.
  const trips = useTripList();
  const memories = useTripMemories((trips ?? []).filter((trip) => tripChip(trip, now) === 'past'));

  // **THE BACK ARROW AND THE SYSTEM BACK ARE ONE FUNCTION** (owner, session 175). This
  // screen is a declared root (`ROOT_PATHS`), so a structural back here is a no-op and the
  // OS leaves the app — correct when there is nowhere in-app to go, and wrong the moment
  // the header renders its arrow back into a live trip. Cold-launched at `/trips` (a PWA
  // shortcut, a reload) there is no history entry to fall back on either, so the divergence
  // is real and not just cosmetic: the button returned to the trip and the gesture quit.
  //
  // A back LAYER rather than a rule in `resolveBack`, because "is there a live trip" is
  // data this screen has already loaded and nav state deliberately does not carry
  // (ADR-0090 keeps the snapshot to navigation facts). Gated on exactly what renders the
  // arrow, and bound to the same handler, so the two cannot drift apart again.
  const hasLiveTrip = (trips ?? []).some((trip) => tripChip(trip, now) === 'now');
  // Stamped BACK for the same reason `runStructural` stamps it (ADR-0140 §3): this is a
  // back that moves, so it must recede rather than advance. It navigates here rather than
  // through the resolver — "is there a live trip" is data only this screen has — which is
  // exactly how it was left reading as a forward push.
  const backToLiveTrip = () => navigate('/', { state: { navDir: NAV_DIR.BACK } });
  useBackLayer(() => {
    backToLiveTrip();
    return { remainsActive: false };
  }, hasLiveTrip);

  // **The way in to sharing is a HOLD, and the visible control is gone** (ADR-0033's
  // 2026-08-30 amendment §1; owner: _"The share icon is taking much space and is causing a
  // line overflow. Perhaps we need a long click instead?"_). Measured at 360px, the icon cost
  // 42px of the content column and put the meta on three lines.
  //
  // Not a new gesture: `lib/useHoldToOpen.ts` is the app's third holdable thing and exists for
  // exactly this trade (ADR-0202) — a hold "costs no pixels", and is "a shortcut, never the
  // only way", paid for by a visible twin. The twin here is the trip header's own share, one
  // tap inside the trip, which is also the keyboard-reachable one ADR-0157 §2 requires.
  //
  // One hook for the whole list plus a ref for which card the finger is on — `NoteSection`'s
  // shape, because a hook cannot be called inside `.map()`.
  const held = useRef<Trip | null>(null);
  const hold = useHoldToOpen(() => {
    // The card's own bucket, not the mode's phase: there is no ModeProvider on this screen.
    if (held.current) onShare(held.current, tripChip(held.current, now) === 'past');
  });
  const holdProps = (trip: Trip) => ({
    ...hold,
    onPointerDown: (event: ReactPointerEvent) => {
      held.current = trip;
      hold.onPointerDown?.(event);
    },
  });

  if (trips === null) return null;

  const buckets: Record<TripChip, Trip[]> = { now: [], soon: [], past: [] };
  for (const trip of trips) buckets[tripChip(trip, now)].push(trip);
  buckets.now.sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  buckets.soon.sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  buckets.past.sort((a, b) => (a.endDate > b.endDate ? -1 : 1));

  // Picking a trip carries its glyph into the shell's switcher pill (ADR-0140 §7). The
  // handoff and the ordinary forward slide are ALTERNATIVES, never both: the shared
  // element is already the answer to "where did this come from", and a translating shell
  // would offset the rect the glyph is aiming at. So when it can't fly — reduced motion,
  // a tile with no measurable box — the plain route transition plays instead.
  const pick = (trip: Trip, card: HTMLElement) => {
    setTripId(trip.id);
    // A cover does not fly: the pill it would land on draws the glyph, and a shared element has
    // to be the same object at both ends (`lib/trip-handoff.ts`).
    const flying = beginTripHandoff(card.querySelector('.flag:not([data-photo])'), trip.id);
    navigate('/', flying ? { state: { navDir: NAV_DIR.HANDOFF } } : undefined);
  };

  // **A year ago today, above everything** (ADR-0240 §7): the trip as its cover, with the place
  // on the scrim. A card is a way into the trip, like its row below, so it opens the same way.
  const anniversaryCard = ({ trip, years, memory }: Anniversary) => {
    const line = `${t.shell.allTrips.anniversary(years)} · ${memory.place}`;
    return (
      <button
        key={`anniv-${trip.id}`}
        className="trip-anniv"
        onClick={(e) => pick(trip, e.currentTarget)}
      >
        {memory.cover ? (
          <PhotoBand
            shot={{ ...memory.cover, of: line }}
            density={BAND_DENSITY.COVER}
            interactive={false}
          />
        ) : (
          <span className="trip-anniv-line">
            {t.shell.allTrips.anniversary(years)} · {autoIsolate(memory.place)}
          </span>
        )}
        <span className="trip-anniv-foot">
          <b>{trip.name}</b>
          <span className="trip-anniv-dates" dir="auto">
            {formatTripDates(trip.startDate, trip.endDate)}
          </span>
        </span>
      </button>
    );
  };

  const hero = (trip: Trip) => (
    <button
      key={trip.id}
      className="trip-hero"
      onClick={(e) => pick(trip, e.currentTarget)}
      {...holdProps(trip)}
    >
      <span className="flag">{trip.icon ?? DEFAULT_TRIP_ICON}</span>
      <span className="main">
        <span className="t">{trip.name}</span>
        <TripMeta trip={trip} />
      </span>
      <span className="go">
        <NavArrow variant="forward" />
      </span>
    </button>
  );

  // **`הסתיים` is deleted rather than promoted** (amendment §3): under a `הסתיים` heading,
  // over dates already past, the chip repeats its own heading and tells no two cards apart.
  // The heading already says it, so nothing is lost — and the countdown, which is the one fact
  // that varies INSIDE a section, gets the trailing slot to itself. A finished trip is not
  // dimmed either (ADR-0240 §7): a memory is not a disabled row.
  const row = (trip: Trip, chip: 'soon' | 'past') => (
    <button
      key={trip.id}
      className="trip-card"
      onClick={(e) => pick(trip, e.currentTarget)}
      {...holdProps(trip)}
    >
      <TripFlag trip={trip} cover={memories.get(trip.id)?.cover} />
      <span className="main">
        <span className="t">{trip.name}</span>
        <TripMeta trip={trip} />
      </span>
      {/* Counted from the DEVICE's today: no itinerary is loaded here, and the trip's own zone
          is the far side's clock — at 00:34 at home this said `מחרתיים` for tomorrow's trip
          (owner, 2026-09-10). Floored because the bucket above is the trip zone's (ADR-0033),
          so on a westward trip's first hours the row is still `בקרוב` and says `היום`. */}
      {chip === 'soon' && (
        <span className="chip soon">
          {t.shell.allTrips.chipSoon(Math.max(0, daysUntilStartOnDevice(trip.startDate, now)))}
        </span>
      )}
    </button>
  );

  // No trips at all → the ZERO STATE, which is the app's designed answer to exactly this
  // (ADR-0024 §2: the dormant departure board plus the create/join pair). `/trips` used to
  // render its own chrome around nothing — a header, a CTA and a grey void between them —
  // because every bucket was empty so every section was skipped.
  //
  // Reusing that screen rather than giving this one an `EmptyState`: a second no-trips
  // surface is the duplication ADRs 0078/0079/0094/0095 exist to undo, and the board being
  // UNPOWERED is the thing trip birth later switches on (ADR-0142). Two of them would mean
  // half the users never see the "before" of that pair.
  //
  // `trips === null` is still loading and must not read as empty.
  if (trips?.length === 0) return <ZeroState onOpenAccount={onOpenAccount} />;

  return (
    <div className="app">
      <header className="zero-head">
        <div className="zero-head-row">
          <div className="head-left">
            {buckets.now.length > 0 && (
              <button className="back" onClick={backToLiveTrip} aria-label={t.shell.allTrips.back}>
                <NavArrow variant="back" />
              </button>
            )}
            {me && (
              <div>
                <div className="zero-hello">{t.shell.allTrips.title}</div>
                <div className="zero-hello-sub">
                  <span className="g-dot" />
                  {t.shell.zeroState.connected(me.user.email)}
                </div>
              </div>
            )}
          </div>
          {me && (
            <div className="head-right">
              <UpdatesBell onOpen={onOpenUpdates} />
              <Avatar
                person={me.user}
                size="inherit"
                className="av account-btn"
                onClick={onOpenAccount}
                label={t.shell.account.title}
              />
            </div>
          )}
        </div>
        {offline && (
          <div className="offline-badge">
            <Icon name="offline" /> {t.header.offlineNow}
          </div>
        )}
      </header>

      <main className="trips-body">
        {tripAnniversaries(buckets.past, memories, deviceToday(now)).map(anniversaryCard)}
        {buckets.now.length > 0 && (
          <>
            <div className="sec">{t.shell.allTrips.sectionNow}</div>
            {buckets.now.map(hero)}
          </>
        )}
        {buckets.soon.length > 0 && (
          <>
            <div className="sec">{t.shell.allTrips.sectionSoon}</div>
            {buckets.soon.map((trip) => row(trip, 'soon'))}
          </>
        )}
        {buckets.past.length > 0 && (
          <>
            <div className="sec">{t.shell.allTrips.sectionPast}</div>
            <LifetimeLine finished={buckets.past} />
            {buckets.past.map((trip) => row(trip, 'past'))}
          </>
        )}

        <div className="spacer" />

        {/* `data-armed` unconditionally: `.create-btn:not([data-armed])` dims to
            0.45, a rule written for CreateTrip's SUBMIT, which is not-ready until
            its form completes (ADR-0150 §8). This button has no form and no
            not-ready state — it navigates — so without the attribute it sat
            permanently dim and read as disabled beside the genuinely disabled
            one. Offline still dims it, through `:disabled`, which is the state
            that actually means "a press could not work". */}
        <button
          className="create-btn"
          data-armed=""
          disabled={offline}
          onClick={() => navigate('/new')}
        >
          <Icon name="plus" /> {t.shell.allTrips.create}
        </button>
        {offline && <p className="offline-note">{t.shell.allTrips.offlineNote}</p>}
        <AssistantWayIn hasTrips offline={offline} />
      </main>
    </div>
  );
}
