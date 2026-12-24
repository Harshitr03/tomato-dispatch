import { Link } from 'react-router';
import { Dish } from '../components/dish';
import { Problem } from '../components/problem';
import { api } from '../lib/api';
import { formatRupees, formatTime } from '../lib/format';
import { isFinished, shortStatus } from '../lib/status';
import { useLoad } from '../lib/use-load';

export function OrdersPage() {
  const { data, error, reload } = useLoad(api.orders);
  const restaurants = useLoad(api.restaurants).data?.restaurants;
  return (
    <main className="page narrow">
      <title>Your orders on Tomato</title>
      <h1>Your orders</h1>
      {error && <Problem error={error} onRetry={reload} />}
      {!data && !error && <div className="skeleton menu-skeleton" role="status" aria-label="Loading your orders" />}
      {data?.orders.length === 0 && (
        <div className="empty">
          <Dish name="Plate" eager />
          <p>You haven’t ordered yet.</p>
          <Link className="primary" to="/">
            Choose a kitchen
          </Link>
        </div>
      )}
      <ul className="past-orders">
        {data?.orders.map((order) => (
          <li key={order.id}>
            <Link to={`/orders/${order.id}`}>
              <span className="thumbs">
                {order.items.slice(0, 3).map((item, i) => (
                  <Dish key={i} name={item.name} />
                ))}
              </span>
              <span className="past-what">
                <b>{restaurants?.find((r) => r.id === order.restaurant_id)?.name ?? 'Your order'}</b>
                <span>{order.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')}</span>
                <span className="hint">{formatTime(order.created_at)}</span>
              </span>
              <span className="past-end">
                <span className="amount">{formatRupees(order.total)}</span>
                <span className={isFinished(order.status) ? 'chip' : 'chip live'}>{shortStatus(order.status)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
