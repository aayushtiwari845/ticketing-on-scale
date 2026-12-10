export type Page<T> = { items: T[]; nextCursor: string | null };
export type Show = { id: string; title: string; subtitle: string; venue: string; city: string; startsAt: string };
export type Section = { id: string; name: string; rows: number; columns: number };
export type Detail = { event: Show; sections: Page<Section> };
export type LayoutSeat = { seatId: string; rowNumber: number; columnNumber: number };
export type SeatState = 'AVAILABLE' | 'HELD' | 'BOOKED';
export type Availability = { seatId: string; state: SeatState };
export type Hold = { id: string; eventId: string; seatId: string; expiresAt: string; serverTime: string };
export type Receipt = { id: string; holdId: string; eventId: string; seatId: string; confirmedAt: string };
export type Ticket = { id: string; bookingId: string; showId: string; seatId: string; issuedAt: string };
export type Identity = { subject: 'demo-alex' | 'demo-sam'; token: string };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

async function request<T>(path: string, options: { token?: string; key?: string; body?: object; signal?: AbortSignal } = {}) {
  const headers = new Headers();
  if (options.token) headers.set('Authorization', 'Bearer ' + options.token);
  if (options.key) headers.set('Idempotency-Key', options.key);
  if (options.body) headers.set('Content-Type', 'application/json');
  const response = await fetch('/api' + path, {
    method: options.body || options.key ? 'POST' : 'GET', headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal ?? AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new ApiError(response.status, payload.code || 'SERVICE_UNAVAILABLE');
  }
  return { value: await response.json() as T, date: Date.parse(response.headers.get('Date') || '') };
}

export async function get<T>(path: string, token?: string, signal?: AbortSignal) {
  return (await request<T>(path, { token, signal })).value;
}
export function signIn(subject: Identity['subject']) {
  return request<Identity>('/demo/token', { body: { subject } });
}
export function reserve(token: string, key: string, eventId: string, seatId: string) {
  return request<Hold>('/holds', { token, key, body: { eventId, seatId } });
}
export function confirm(token: string, key: string, id: string) {
  return request<Receipt>('/holds/' + id + '/confirm', { token, key });
}
export async function all<T>(path: string, signal: AbortSignal): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = '';
  do {
    const separator = path.includes('?') ? '&' : '?';
    const query = cursor ? separator + 'after=' + encodeURIComponent(cursor) : '';
    const result: Page<T> = await get(path + query, undefined, signal);
    rows.push(...result.items);
    cursor = result.nextCursor;
  } while (cursor);
  return rows;
}

const messages: Record<string, string> = {
  SEAT_HELD: 'Another customer got this seat first. Choose an available seat.',
  SEAT_SOLD: 'This seat has sold. Choose an available seat.',
  HOLD_EXPIRED: 'Your hold expired. Choose an available seat to try again.',
  HOLD_NOT_FOUND: 'This hold is unavailable for this account.',
  BOOKING_NOT_FOUND: 'This booking is unavailable for this account.',
  AUTH_REQUIRED: 'Your session expired. Choose a demo customer to sign in again.',
  KEY_REUSED: 'This checkout request has changed. Refresh and try again.',
};
export function message(error: unknown) {
  if (error instanceof ApiError && messages[error.code]) return messages[error.code];
  return 'We couldn’t reach the service. Please try again.';
}

export function dateLabel(value: string) {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
    .format(new Date(value));
}
