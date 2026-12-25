import { useState } from 'react';
import { Link } from 'react-router';
import { distanceMetres, type Location } from '../../../src/common/geo.js';
import { Dish, Spread } from '../components/dish';
import { Icon } from '../components/icon';
import { Problem } from '../components/problem';
import { api, type RestaurantsResponseDto } from '../lib/api';
import { FURTHEST_METRES, useDropoff, whereAmI } from '../lib/dropoff';
import { formatDistance } from '../lib/format';
import { tableOf } from '../lib/pictures';
import { useSignedIn } from '../lib/session';
import { isFinished, shortStatus } from '../lib/status';
import { useLoad } from '../lib/use-load';

type Kitchen = RestaurantsResponseDto['restaurants'][number];

export function HomePage() {
  const { data, error, reload } = useLoad(api.restaurants);
  const signedIn = useSignedIn();
  const { dropoff, deliverTo } = useDropoff();
  const kitchens = data?.restaurants ?? [];

  return (
    <main className="page">
      <title>Kitchens on Tomato</title>
      {signedIn && <ActiveOrders kitchens={kitchens} />}

      <div className="home-head">
        <h1>What are you hungry for?</h1>
        <WhereTo located={dropoff !== null} onLocated={deliverTo} />
      </div>
      {error && <Problem error={error} onRetry={reload} />}
      {!data && !error && (
        <div className="kitchens" role="status" aria-label="Loading kitchens">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton kitchen-skeleton" />
          ))}
        </div>
      )}
      {data?.restaurants.length === 0 && (
        <p>
          No kitchens have a menu yet. Run <code>npm run db:seed</code> to add four.
        </p>
      )}
      {kitchens.length > 0 && (
        <>
          <ul className="rail" aria-label="Dishes">
            {[0, 1, 2].flatMap((nth) =>
              kitchens.slice(0, 6).flatMap((kitchen) => {
                const dish = kitchen.top_dishes[nth];
                return dish === undefined ? [] : (
                  <li key={`${kitchen.id}${dish}`}>
                    <Link to={`/restaurants/${kitchen.id}`}>
                      <Dish name={dish} />
                      <span>{dish}</span>
                    </Link>
                  </li>
                );
              }),
            )}
          </ul>
          <h2 className="section-title">Kitchens in Bengaluru</h2>
          <ul className="kitchens">
            {kitchens.map((kitchen) => (
              <KitchenCard key={kitchen.id} kitchen={kitchen} dropoff={dropoff} />
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

function ActiveOrders({ kitchens }: { kitchens: Kitchen[] }) {
  const { data } = useLoad(api.orders);
  const active = data?.orders.filter((order) => !isFinished(order.status)) ?? [];
  const nameOf = (id: string) => kitchens.find((kitchen) => kitchen.id === id)?.name ?? 'Your order';
  if (active.length === 0) return null;
  return (
    <ul className="active-orders" aria-label="Orders in progress">
      {active.slice(0, 3).map((order) => (
        <li key={order.id}>
          <Link to={`/orders/${order.id}`}>
            <Dish name={order.items[0]!.name} eager />
            <span>
              <b>{order.payment_status === 'UNPAID' ? 'Waiting for payment' : shortStatus(order.status)}</b>
              <span>{nameOf(order.restaurant_id)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function KitchenCard({ kitchen, dropoff }: { kitchen: Kitchen; dropoff: Location | null }) {
  const metres = dropoff && distanceMetres(kitchen.location, dropoff);
  return (
    <li>
      <Link className={`kitchen ${tableOf(kitchen.id)}`} to={`/restaurants/${kitchen.id}`}>
        <Spread dishes={kitchen.top_dishes} />
        <div>
          <h3>{kitchen.name}</h3>
          <p>{kitchen.top_dishes.join(', ')}</p>
          {metres !== null && (
            <p className="distance">
              {formatDistance(metres)} away{metres > FURTHEST_METRES && ', too far to deliver'}
            </p>
          )}
        </div>
      </Link>
    </li>
  );
}

function WhereTo({ located, onLocated }: { located: boolean; onLocated: (at: Location) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function locate() {
    setBusy(true);
    setError(null);
    try {
      onLocated(await whereAmI());
    } catch (caught) {
      setError(caught as Error);
    }
    setBusy(false);
  }

  return (
    <div className="where">
      <button type="button" onClick={locate} disabled={busy}>
        <Icon name="place" />
        {busy ? 'Finding you…' : located ? 'Update my location' : 'Use my location'}
      </button>
      {error && <p className="hint" role="alert">{error.message}</p>}
    </div>
  );
}
