import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { Dish } from '../components/dish';
import { Problem } from '../components/problem';
import { Tomato } from '../components/tomato';
import { api, ApiError } from '../lib/api';
import { signIn } from '../lib/session';

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'That email and password don’t match. Check both, or create an account.',
  EMAIL_TAKEN: 'This email already has an account. Sign in instead.',
};

const TABLE = ['Butter Chicken', 'Chicken Biryani', 'Benne Masala Dosa', 'Prawn Ghee Roast', 'Garlic Naan', 'Solkadhi', 'Paneer Tikka'];

export interface SignInState {
  /** Where to go once signed in. */
  from?: string;
  /** Set when the visitor was placing an order. */
  basketOpen?: boolean;
}

export function SignInPage({ ordering = false }: { ordering?: boolean }) {
  const [isNew, setIsNew] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    setBusy(true);
    setError(null);
    try {
      const account = await (isNew ? api.register(email, password) : api.login(email, password));
      if (account.role !== 'customer') {
        throw new Error('These screens are for customers. Sign in with a customer account.');
      }
      signIn(account.token);
    } catch (caught) {
      const known = caught instanceof ApiError ? MESSAGES[caught.code] : undefined;
      setError(known ? new Error(known) : (caught as Error));
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <title>Sign in to Tomato</title>
      <div className="signin-table table-leaf" aria-hidden="true">
        {TABLE.map((name) => (
          <Dish key={name} name={name} eager />
        ))}
      </div>
      <div className="signin-side">
        <Link to="/" className="wordmark">
          <Tomato />
          Tomato
        </Link>
        <h1>{ordering ? 'Sign in to place your order' : 'Bengaluru’s kitchens, followed all the way to your door'}</h1>
        {ordering && <p>Your basket is saved. You’ll come straight back to it.</p>}
        <form onSubmit={submit}>
          <label>
            Email
            <input name="email" type="email" autoComplete="email" required maxLength={254} />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              autoComplete={isNew ? 'new-password' : 'current-password'}
              required
              minLength={isNew ? 8 : 1}
              maxLength={128}
              aria-describedby={isNew ? 'password-hint' : undefined}
            />
          </label>
          {isNew && (
            <p id="password-hint" className="hint">
              At least 8 characters.
            </p>
          )}
          {error && <Problem error={error} />}
          <button className="primary" disabled={busy}>
            {isNew ? 'Create account' : 'Sign in'}
          </button>
        </form>
        <button
          type="button"
          className="quiet"
          onClick={() => {
            setIsNew(!isNew);
            setError(null);
          }}
        >
          {isNew ? 'I already have an account' : 'Create an account'}
        </button>
      </div>
    </main>
  );
}
