import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { distanceMetres, type Location } from '../../../src/common/geo.js';
import { Dish, Spread } from '../components/dish';
import { Icon } from '../components/icon';
import { MapView } from '../components/map/map-view';
import { Problem } from '../components/problem';
import { api, ApiError, type RestaurantResponseDto } from '../lib/api';
import { useBasket } from '../lib/basket';
import { FURTHEST_METRES, useDropoff, whereAmI } from '../lib/dropoff';
import { formatDistance, formatRupees } from '../lib/format';
import { tableOf } from '../lib/pictures';
import { readToken } from '../lib/session';
import { useLoad } from '../lib/use-load';
import type { SignInState } from './sign-in';

const MOST_PER_DISH = 20;
const WIDE = '(min-width: 56.01rem)';

export function RestaurantPage() {
  const { id } = useParams() as { id: string };
  const { data, error, reload } = useLoad((signal) => api.restaurant(id, signal), id);
  if (!data) {
    return (
      <main className="page">
        {error ? <Problem error={error} onRetry={reload} /> : <div className="skeleton menu-skeleton" role="status" aria-label="Loading the menu" />}
      </main>
    );
  }
  return <Menu key={id} restaurant={data} onMenuChanged={reload} />;
}

function Menu({ restaurant, onMenuChanged }: { restaurant: RestaurantResponseDto; onMenuChanged: () => void }) {
  const navigate = useNavigate();
  const basket = useBasket(restaurant.id);
  const { dropoff, deliverTo: saveDropoff } = useDropoff();
  const [problem, setProblem] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [vegOnly, setVegOnly] = useState(false);
  const sheet = useBasketSheet();

  const lines = restaurant.menu.flatMap((dish) => {
    const quantity = basket.counts[dish.name] ?? 0;
    return quantity > 0 ? [{ name: dish.name, quantity, price: dish.price }] : [];
  });
  const totalPaise = lines.reduce((sum, line) => sum + Math.round(line.price * 100) * line.quantity, 0);
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const total = formatRupees(totalPaise / 100);
  const distance = dropoff && distanceMetres(restaurant.location, dropoff);
  const tooFar = distance !== null && distance > FURTHEST_METRES;

  function deliverTo(at: Location) {
    saveDropoff(at);
    setProblem(null);
    basket.renewKey();
  }

  async function useMyLocation() {
    try {
      deliverTo(await whereAmI());
    } catch (caught) {
      setProblem(caught as Error);
    }
  }

  const signInFirst = () =>
    navigate('/sign-in', { state: { from: `/restaurants/${restaurant.id}`, basketOpen: true } satisfies SignInState });

  async function placeOrder() {
    if (!dropoff) return setProblem(new Error('Tap the map to show where you are, then place the order.'));
    if (tooFar) return setProblem(new Error('That’s too far for this kitchen. Pick a place within 15 km.'));
    if (!readToken()) return signInFirst();
    setBusy(true);
    setProblem(null);
    try {
      const order = await api.placeOrder({ restaurant_id: restaurant.id, items: lines, dropoff }, basket.key);
      basket.clear();
      navigate(`/orders/${order.id}`);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'UNAUTHENTICATED') return signInFirst();
      const changed = caught instanceof ApiError && caught.code === 'MENU_CHANGED';
      if (changed) onMenuChanged();
      setProblem(changed ? new Error('The menu just changed. Check your basket, then order again.') : (caught as Error));
      setBusy(false);
    }
  }

  const stepper = (dish: string) => (
    <Stepper dish={dish} count={basket.counts[dish] ?? 0} onChange={(next) => basket.setCount(dish, next)} />
  );

  return (
    <main>
      <title>{`${restaurant.name} on Tomato`}</title>
      <div inert={sheet.open}>
        <header className={`banner ${tableOf(restaurant.id)}`}>
          <div>
            <Link className="back" to="/">
              <Icon name="back" />
              All kitchens
            </Link>
            <h1>{restaurant.name}</h1>
            {distance !== null && (
              <p>
                {formatDistance(distance)} away{tooFar && ', too far to deliver'}
              </p>
            )}
          </div>
          <Spread dishes={restaurant.menu.map((dish) => dish.name)} />
        </header>
      </div>
      <div className="page with-basket">
        <section inert={sheet.open}>
          <div className="menu-head">
            <h2>Menu</h2>
            <label className="switch">
              <input type="checkbox" role="switch" checked={vegOnly} onChange={(event) => setVegOnly(event.target.checked)} />
              Veg only
            </label>
          </div>
          <ul className="menu">
            {restaurant.menu
              .filter((dish) => dish.is_veg || !vegOnly)
              .map((dish) => (
                <li key={dish.name}>
                  <div>
                    <span className={dish.is_veg ? 'diet veg' : 'diet'} role="img" aria-label={dish.is_veg ? 'Vegetarian' : 'Not vegetarian'} />
                    <h3>{dish.name}</h3>
                    <p className="amount">{formatRupees(dish.price)}</p>
                    <p className="hint">{dish.description}</p>
                  </div>
                  <div className="menu-picture">
                    <Dish name={dish.name} />
                    {stepper(dish.name)}
                  </div>
                </li>
              ))}
          </ul>
          {count > 0 && (
            <button type="button" className="primary basket-bar" onClick={sheet.show}>
              <span>
                View basket, {count} {count === 1 ? 'item' : 'items'}
              </span>
              <span>{total}</span>
            </button>
          )}
        </section>

        {sheet.open && <div className="backdrop" onClick={sheet.hide} />}
        <aside className="basket" aria-label="Basket" data-open={sheet.open}>
          <div className="basket-head">
            <h2>Your basket</h2>
            <button type="button" className="sheet-close" aria-label="Close basket" onClick={sheet.hide}>
              <Icon name="close" />
            </button>
          </div>
          {lines.length === 0 ? (
            <div className="empty">
              <Dish name="Plate" eager />
              <p className="hint">Add a dish to start your order.</p>
            </div>
          ) : (
            <>
              <ul className="basket-lines">
                {lines.map((line) => (
                  <li key={line.name}>
                    <Dish name={line.name} />
                    <span>
                      <b>{line.name}</b>
                      <span className="amount">{formatRupees(line.quantity * line.price)}</span>
                    </span>
                    {stepper(line.name)}
                  </li>
                ))}
              </ul>
              <h3>Deliver to</h3>
              <MapView pins={{ kitchen: restaurant.location, home: dropoff }} onPick={deliverTo} />
              <div className="dropoff">
                <p className="hint">
                  {distance === null ? 'Tap the map to show where you are.' : `${formatDistance(distance)} from the kitchen`}
                </p>
                <button type="button" className="quiet" onClick={useMyLocation}>
                  Use my location
                </button>
              </div>
              {problem && <Problem error={problem} />}
              <button type="button" className="primary" onClick={placeOrder} disabled={busy}>
                <span>Place order</span>
                <span>{total}</span>
              </button>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}

/** On a phone the basket slides up over the menu. On a wide screen it is always beside it. */
function useBasketSheet() {
  const { state } = useLocation() as { state: { basketOpen?: boolean } | null };
  const [open, setOpen] = useState(() => state?.basketOpen === true && !window.matchMedia(WIDE).matches);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close();
    const wide = window.matchMedia(WIDE);
    window.addEventListener('keydown', onKey);
    wide.addEventListener('change', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', close);
    };
  }, [open]);
  return { open, show: () => setOpen(true), hide: () => setOpen(false) };
}

function Stepper({ dish, count, onChange }: { dish: string; count: number; onChange: (count: number) => void }) {
  if (count === 0) {
    return (
      <button type="button" className="add" aria-label={`Add ${dish}`} onClick={() => onChange(1)}>
        Add
      </button>
    );
  }
  return (
    <div className="stepper" role="group" aria-label={`${dish} quantity`}>
      <button type="button" aria-label={`One less ${dish}`} onClick={() => onChange(count - 1)}>
        −
      </button>
      <output>{count}</output>
      <button
        type="button"
        aria-label={`One more ${dish}`}
        disabled={count >= MOST_PER_DISH}
        onClick={() => onChange(count + 1)}
      >
        +
      </button>
    </div>
  );
}
