import { useEffect, useState } from 'react';
import { distanceMetres } from '../../../src/common/geo.js';
import { Dish } from '../components/dish';
import { MapView } from '../components/map/map-view';
import { Problem } from '../components/problem';
import { Vine } from '../components/vine';
import { formatDistance, formatRupees } from '../lib/format';
import { isAt } from '../lib/riding';
import { type Offer, useShift } from '../lib/use-shift';

export function RidePage() {
  const ride = useShift();
  if (!ride.shift) {
    return (
      <main className="page narrow">
        <title>Ride with Tomato</title>
        <h1>Take a delivery yourself</h1>
        <div className="ride-intro">
          <p>
            Go online as a test rider in Whitefield. This page plays a customer who orders and a kitchen that cooks, and the
            real dispatch system sends you the offer.
          </p>
          <ol>
            <li>Accept the offer within 30 seconds, or let it run out and see what happens.</li>
            <li>Ride to the kitchen and pick up the food. The map moves you along.</li>
            <li>Deliver it to the customer.</li>
          </ol>
          {ride.notice && <p role="status">{ride.notice}</p>}
          {ride.problem && <Problem error={ride.problem} />}
          <button type="button" className="primary" disabled={ride.busy} onClick={ride.goOnline}>
            Go online
          </button>
          <p className="hint">You don’t need an account. No money moves and no real food is involved.</p>
        </div>
      </main>
    );
  }
  return <OnShift ride={ride} shift={ride.shift} />;
}

type Ride = ReturnType<typeof useShift>;

function OnShift({ ride, shift }: { ride: Ride; shift: NonNullable<Ride['shift']> }) {
  const { order, offer } = ride;
  const status = order?.status ?? 'PLACED';
  const mine = order?.rider_id === shift.rider.id;
  const delivered = status === 'DELIVERED';
  const { kitchen, home, at, dish } = shift;

  return (
    <main className="tracking">
      <title>{`${title(status, mine, offer !== null)} | Tomato`}</title>
      <div className="tracking-map">
        <MapView pins={{ kitchen, home, rider: at }} />
      </div>
      <div className="tracking-panel">
        <div aria-live="polite">
          <h1>{title(status, mine, offer !== null)}</h1>
          {ride.notice && <p className="hint">{ride.notice}</p>}
        </div>

        {offer && !mine && (
          <div className="ride-action">
            <Countdown offer={offer} />
            <p>
              Kitchen {formatDistance(distanceMetres(at, kitchen))} away, then {formatDistance(distanceMetres(kitchen, home))} to
              the customer.
            </p>
            <button type="button" className="primary" disabled={ride.busy} onClick={ride.accept}>
              Accept
            </button>
          </div>
        )}
        {status === 'READY' && mine && (
          <Leg
            place="kitchen"
            metres={isAt(at, kitchen) ? 0 : distanceMetres(at, kitchen)}
            label="Picked up"
            busy={ride.busy}
            onDone={() => ride.move('PICKED_UP')}
          />
        )}
        {status === 'PICKED_UP' && (
          <Leg
            place="customer"
            metres={isAt(at, home) ? 0 : distanceMetres(at, home)}
            label="Delivered"
            busy={ride.busy}
            onDone={() => ride.move('DELIVERED')}
          />
        )}
        {delivered && (
          <button type="button" className="primary" disabled={ride.busy} onClick={ride.nextOrder}>
            Take another order
          </button>
        )}
        {ride.problem && <Problem error={ride.problem} />}

        <Vine status={status} />

        <section className="receipt">
          <div className="receipt-head table-leaf">
            <h2>The order</h2>
            <span className="thumbs" aria-hidden="true">
              <Dish name={dish.name} eager />
            </span>
          </div>
          <ul className="lines">
            <li>
              <span>1 × {dish.name}</span>
              <span className="amount">{formatRupees(dish.price)}</span>
            </li>
          </ul>
        </section>

        <button type="button" className="quiet offline" onClick={ride.goOffline}>
          Go offline
        </button>
      </div>
    </main>
  );
}

function title(status: string, mine: boolean, offered: boolean): string {
  switch (status) {
    case 'PLACED':
      return 'You’re online. A customer is ordering';
    case 'ACCEPTED':
      return 'The kitchen is cooking';
    case 'READY':
      if (mine) return 'Ride to the kitchen';
      return offered ? 'New order for you' : 'Food’s ready, waiting for your offer';
    case 'PICKED_UP':
      return 'Take it to the customer';
    default:
      return 'Delivered. Nice riding';
  }
}

function Countdown({ offer }: { offer: Offer }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((offer.endsAt - now) / 1000));
  return (
    <p className="eta">
      <b>{seconds}</b> seconds to accept
    </p>
  );
}

interface LegProps {
  place: string;
  metres: number;
  label: string;
  busy: boolean;
  onDone: () => void;
}

function Leg({ place, metres, label, busy, onDone }: LegProps) {
  return (
    <div className="ride-action">
      <p>{metres > 0 ? `${formatDistance(metres)} to the ${place}.` : `You’re at the ${place}.`}</p>
      <button type="button" className="primary" disabled={busy || metres > 0} onClick={onDone}>
        {label}
      </button>
    </div>
  );
}
