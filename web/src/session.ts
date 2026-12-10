import { useState } from 'react';
import { type Hold, type Identity, signIn } from './api';

function load<T>(key: string): T | null {
  const raw = sessionStorage.getItem(key);
  return raw ? JSON.parse(raw) as T : null;
}

export function useSession() {
  const [identity, setIdentity] = useState(() => load<Identity>('identity'));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  async function switchTo(subject: Identity['subject']) {
    setWorking(true);
    setError('');
    try {
      const { value } = await signIn(subject);
      sessionStorage.setItem('identity', JSON.stringify(value));
      setIdentity(value);
    } catch {
      setError('Sign-in is temporarily unavailable. Try again.');
    } finally {
      setWorking(false);
    }
  }
  return { identity, working, error, switchTo };
}
export type ActiveHold = { receipt: Hold; clockOffset: number };
type Checkout = { hold?: ActiveHold; pendingSeat?: string; holdKey?: string; confirmKey?: string };

export function checkout(subject: string, event: string) {
  return load<Checkout>('checkout:' + subject + ':' + event) || {};
}
export function saveCheckout(subject: string, event: string, state: Checkout) {
  sessionStorage.setItem('checkout:' + subject + ':' + event, JSON.stringify(state));
}
