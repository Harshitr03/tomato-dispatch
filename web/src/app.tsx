import type { ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { Icon } from './components/icon';
import { Tomato } from './components/tomato';
import { signOut, useSignedIn } from './lib/session';
import { HomePage } from './pages/home';
import { OrderPage } from './pages/order';
import { OrdersPage } from './pages/orders';
import { RidePage } from './pages/ride';
import { RestaurantPage } from './pages/restaurant';
import { SignInPage, type SignInState } from './pages/sign-in';

export function App() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInRoute />} />
      <Route
        path="/orders"
        element={
          <CustomersOnly>
            <OrdersPage />
          </CustomersOnly>
        }
      />
      <Route
        path="/orders/:id"
        element={
          <CustomersOnly>
            <OrderPage />
          </CustomersOnly>
        }
      />
      <Route path="/" element={<WithBar><HomePage /></WithBar>} />
      <Route path="/restaurants/:id" element={<WithBar><RestaurantPage /></WithBar>} />
      <Route path="/ride" element={<WithBar><RidePage /></WithBar>} />
      <Route
        path="*"
        element={
          <WithBar>
            <main className="page">
              <h1>There’s nothing at this address</h1>
              <Link to="/">See all kitchens</Link>
            </main>
          </WithBar>
        }
      />
    </Routes>
  );
}

function SignInRoute() {
  const { from = '/', basketOpen } = (useLocation().state ?? {}) as SignInState;
  return useSignedIn() ? <Navigate to={from} state={{ basketOpen }} replace /> : <SignInPage ordering={basketOpen} />;
}

function CustomersOnly({ children }: { children: ReactNode }) {
  return useSignedIn() ? <WithBar>{children}</WithBar> : <SignInPage />;
}

function WithBar({ children }: { children: ReactNode }) {
  const signedIn = useSignedIn();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  function leave() {
    signOut();
    navigate('/');
  }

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
            <NavLink className="tab" to="/ride">
              <Icon name="ride" />
              Ride
            </NavLink>
          </div>
          {signedIn ? (
            <button type="button" onClick={leave}>
              Sign out
            </button>
          ) : (
            <Link to="/sign-in" state={{ from: pathname } satisfies SignInState}>
              Sign in
            </Link>
          )}
        </nav>
      </header>
      {children}
    </>
  );
}
