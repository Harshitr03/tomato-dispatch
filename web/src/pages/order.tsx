import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Dish } from '../components/dish';
import { MapView } from '../components/map/map-view';
import { Problem } from '../components/problem';
import { Support } from '../components/support';
import { Vine } from '../components/vine';
import { Simulation } from '../components/simulation';
import { api, ApiError, type OrderResponseDto } from '../lib/api';
import { formatRupees } from '../lib/format';
import { tableOf } from '../lib/pictures';
import { headline, isFinished } from '../lib/status';
import { useLoad } from '../lib/use-load';
import { useTracking } from '../lib/use-tracking';

export function OrderPage() {
  const { id } = useParams() as { id: string };
  const { data: order, error, reload } = useLoad((signal) => api.order(id, signal), id);
  if (!order || order.id !== id) {
    return (
      <main className="page">
        {error ? <Problem error={error} onRetry={reload} /> : <div className="skeleton menu-skeleton" role="status" aria-label="Loading your order" />}
      </main>
    );
  }
  return <LiveOrder key={id} order={order} reload={reload} />;
}

function LiveOrder({ order, reload }: { order: OrderResponseDto; reload: () => void }) {
  const { latest, connected } = useTracking(order.id);
  const restaurant = useLoad((signal) => api.restaurant(order.restaurant_id, signal), order.restaurant_id).data;

  const status = latest?.status ?? order.status;
  // The live stream does not mention payment, but no kitchen can accept an unpaid order.
  const paid = order.payment_status === 'PAID' || (status !== 'PLACED' && status !== 'CANCELLED');
  const rider = latest?.rider ?? null;
  const riderAt = rider && rider.lat !== null && rider.lng !== null ? { lat: rider.lat, lng: rider.lng } : null;
  const minutes = paid && latest?.eta_seconds != null ? Math.max(1, Math.round(latest.eta_seconds / 60)) : null;
  const finished = isFinished(status);

  return (
    <main className="tracking">
      <title>{`${headline(status, paid, rider !== null)} | Tomato`}</title>
      <div className="tracking-map">
        {restaurant && (
          <MapView pins={{ kitchen: restaurant.location, home: order.dropoff, rider: finished ? null : riderAt }} />
        )}
      </div>
      <div className="tracking-panel">
        <div aria-live="polite">
          <h1>{headline(status, paid, rider !== null)}</h1>
          {minutes !== null && !finished && (
            <p className="eta">
              about <b>{minutes}</b> min
            </p>
          )}
          {rider && !riderAt && !finished && <p className="hint">Your rider’s location isn’t coming through right now.</p>}
          {!connected && !finished && <p className="hint">Connection lost. Reconnecting…</p>}
        </div>
        {status !== 'CANCELLED' && <Vine status={status} />}
        {status === 'CANCELLED' && paid && (
          <p>You paid for this order. Refunds aren’t automatic yet, so it has to be sent back by hand.</p>
        )}
        {status === 'PLACED' && <BeforeCooking order={order} paid={paid} reload={reload} />}
        {paid && !finished && restaurant && <Simulation order={order} kitchen={restaurant.location} riderId={rider?.id} />}

        <section className="receipt">
          <div className={`receipt-head ${tableOf(order.restaurant_id)}`}>
            <h2>{restaurant?.name ?? 'Your order'}</h2>
            <span className="thumbs" aria-hidden="true">
              {order.items.slice(0, 3).map((item, i) => (
                <Dish key={i} name={item.name} eager />
              ))}
            </span>
          </div>
          <ul className="lines">
            {order.items.map((item, i) => (
              <li key={i}>
                <span>
                  {item.quantity} × {item.name}
                </span>
                <span className="amount">{formatRupees(item.quantity * item.price)}</span>
              </li>
            ))}
            <li className="total">
              <span>{paid ? 'Paid' : status === 'CANCELLED' ? 'Total' : 'To pay'}</span>
              <span className="amount">{formatRupees(order.total)}</span>
            </li>
          </ul>
        </section>
        <Support orderId={order.id} />
        {finished && (
          <Link className="again" to={`/restaurants/${order.restaurant_id}`}>
            Order from here again
          </Link>
        )}
      </div>
    </main>
  );
}

function BeforeCooking({ order, paid, reload }: { order: OrderResponseDto; paid: boolean; reload: () => void }) {
  const [problem, setProblem] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (caught) {
      const noPayments = caught instanceof ApiError && caught.code === 'ROUTE_NOT_FOUND';
      setProblem(noPayments ? new Error('Online payment isn’t set up on this server yet.') : (caught as Error));
    }
    setBusy(false);
    setConfirming(false);
    reload();
  }

  return (
    <div className="before-cooking">
      {!paid && (
        <>
          <button type="button" className="primary" disabled={busy} onClick={() => run(() => api.payOrder(order.id))}>
            <span>Pay</span>
            <span>{formatRupees(order.total)}</span>
          </button>
          <p className="hint">This is a test payment. No money moves.</p>
        </>
      )}
      {problem && <Problem error={problem} />}
      {confirming ? (
        <div className="confirm">
          <p>{paid ? 'Cancel this order? The refund isn’t automatic yet.' : 'Cancel this order?'}</p>
          <button type="button" className="quiet" disabled={busy} onClick={() => run(() => api.cancelOrder(order.id))}>
            Cancel order
          </button>
          <button type="button" className="quiet" onClick={() => setConfirming(false)}>
            Keep it
          </button>
        </div>
      ) : (
        <button type="button" className="quiet" onClick={() => setConfirming(true)}>
          Cancel order
        </button>
      )}
    </div>
  );
}
