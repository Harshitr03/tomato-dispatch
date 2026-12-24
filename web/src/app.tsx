import { Link, NavLink, Route, Routes } from 'react-router';
import { Icon } from './components/icon';
import { Tomato } from './components/tomato';
import { signOut, useSignedIn } from './lib/session';
import { HomePage } from './pages/home';
import { OrderPage } from './pages/order';
import { OrdersPage } from './pages/orders';
import { RestaurantPage } from './pages/restaurant';
import { SignInPage } from './pages/sign-in';

export function App() {
  if (!useSignedIn()) return <SignInPage />;
  return (
    <>
      <header className="topbar">
        <Link to="/" className="wordmark">
          <Tomato />
          Tomato
        </Link>
        <nav aria-label="Main">
          <div className="tabs">
          <NavLink className="tab" to="/" end>
            <Icon name="kitchens" />
            Kitchens
          </NavLink>
          <NavLink className="tab" to="/orders">
            <Icon name="orders" />
            Your orders
          </NavLink>
          </div>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/restaurants/:id" element={<RestaurantPage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/:id" element={<OrderPage />} />
        <Route
          path="*"
          element={
            <main className="page">
              <h1>There’s nothing at this address</h1>
              <Link to="/">See all kitchens</Link>
            </main>
          }
        />
      </Routes>
    </>
  );
}
