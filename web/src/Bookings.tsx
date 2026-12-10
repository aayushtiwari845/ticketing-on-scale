import { useEffect, useState } from 'react';
import { dateLabel, get, message, type Identity, type Page, type Receipt, type Ticket } from './api';

function TicketView({ id, token }: { id: string; token: string }) {
  const [ticket, setTicket] = useState<Ticket>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const control = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2000;
    let checks = 0;
    setPaused(false);
    async function poll() {
      try {
        const result = await get<{ items: Ticket[] }>('/me/tickets?bookingId=' + id, token, control.signal);
        if (control.signal.aborted) return;
        setError('');
        if (result.items[0]) {
          setTicket(result.items[0]);
          return;
        }
      } catch (error) {
        if (!control.signal.aborted) setError(message(error));
      }
      if (control.signal.aborted) return;
      if (++checks < 10) {
        timer = setTimeout(poll, delay);
        delay = Math.min(delay * 2, 10000);
      } else setPaused(true);
    }
    void poll();
    return () => { control.abort(); clearTimeout(timer); };
  }, [id, token, refresh]);
  return ticket ? <div className="ticket" aria-label="Issued ticket"><p className="eyebrow">TICKET READY</p>
    <h3>{ticket.seatId}</h3><span className="muted">Ticket ID</span><code>{ticket.id}</code>
  </div> : <div className="ticket" aria-live="polite">
    <h3>Preparing ticket</h3>
    <p>{paused ? 'Automatic checks ended. Refresh to check again.' : 'Your booking is confirmed. We’ll check again automatically.'}</p>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="secondary" onClick={() => setRefresh(value => value + 1)}>Refresh ticket</button>
  </div>;
}

export default function Bookings({ identity }: { identity: Identity | null }) {
  const id = new URLSearchParams(location.search).get('id');
  const [receipt, setReceipt] = useState<Receipt>();
  const [list, setList] = useState<Receipt[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!identity) return;
    const control = new AbortController();
    const tasks: Promise<unknown>[] = [];
    if (id) tasks.push(get<Receipt>('/bookings/' + id, identity.token, control.signal).then(setReceipt));
    tasks.push(get<Page<Receipt>>('/me/bookings', identity.token, control.signal).then(data => {
      setList(data.items);
      setCursor(data.nextCursor);
    }));
    Promise.all(tasks).catch(error => { if (!control.signal.aborted) setError(message(error)); })
      .finally(() => { if (!control.signal.aborted) setLoading(false); });
    return () => control.abort();
  }, [id, identity]);

  async function next() {
    if (!identity || !cursor || loading) return;
    setLoading(true);
    setError('');
    try {
      const data = await get<Page<Receipt>>('/me/bookings?after=' + encodeURIComponent(cursor), identity.token);
      setList(previous => [...previous, ...data.items]);
      setCursor(data.nextCursor);
    } catch (error) {
      setError(message(error));
    } finally {
      setLoading(false);
    }
  }
  return <main className="wrap inner">
    <a className="back" href="/">← All events</a>
    <p className="eyebrow">YOUR TICKETS</p><h1>My bookings</h1>
    {!identity && <p>Choose a demo customer in the header to see their bookings.</p>}
    {identity && loading && <p role="status">Loading bookings…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {receipt && identity && <section className="panel receipt">
      <p className="eyebrow">CONFIRMED</p><h2>Booking confirmed</h2>
      <p>{receipt.seatId} · {dateLabel(receipt.confirmedAt)} IST</p>
      <span className="muted">Booking ID</span><code>{receipt.id}</code>
      <TicketView id={receipt.id} token={identity.token} />
    </section>}
    {!!list.length && <ul className="booking-list">{list.map(booking => <li key={booking.id}>
      <a href={'/bookings?id=' + booking.id}><strong>{booking.seatId}</strong><span>{dateLabel(booking.confirmedAt)} IST</span>
        <span aria-hidden="true">↗</span></a>
    </li>)}</ul>}
    {!loading && identity && !list.length && !error && <p>You have no bookings yet. <a href="/">Browse events →</a></p>}
    {cursor && <button className="secondary" onClick={next} disabled={loading}>More bookings</button>}
  </main>;
}
