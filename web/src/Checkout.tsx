import { useEffect, useState } from 'react';
import { all, ApiError, confirm, dateLabel, get, message, reserve, type Availability, type Detail,
  type Identity, type LayoutSeat, type SeatState } from './api';
import { checkout, saveCheckout, type ActiveHold } from './session';

function SeatMap({ seats, states, selected, select, columns, disabled }: {
  seats: LayoutSeat[]; states: Map<string, SeatState>; selected: string; select: (seat: string) => void;
  columns: number; disabled: boolean;
}) {
  return <>
    <div className="stage">STAGE</div>
    <div className="seat-scroll"><div className="seat-map" style={{ gridTemplateColumns: 'repeat(' + columns + ', 2.45rem)' }}>
      {seats.map(seat => {
        const state = states.get(seat.seatId);
        const active = seat.seatId === selected;
        return <button type="button" key={seat.seatId} className={'seat ' + (state || 'UNKNOWN').toLowerCase()}
          aria-label={seat.seatId + ' ' + (state || 'loading').toLowerCase()} aria-pressed={active}
          title={seat.seatId + ' · ' + (state || 'Loading')} disabled={disabled || state !== 'AVAILABLE'}
          style={{ gridRow: seat.rowNumber, gridColumn: seat.columnNumber }} onClick={() => select(seat.seatId)}>
          {seat.columnNumber}
        </button>;
      })}
    </div></div>
    <div className="legend"><span><i /> Available</span><span><i className="held" /> Held</span><span><i className="booked" /> Sold</span></div>
  </>;
}

export default function Checkout({ id, identity }: { id: string; identity: Identity | null }) {
  const subject = identity?.subject ?? '';
  const [detail, setDetail] = useState<Detail>();
  const [section, setSection] = useState('');
  const [seats, setSeats] = useState<LayoutSeat[]>([]);
  const [states, setStates] = useState(new Map<string, SeatState>());
  const [hold, setHold] = useState<ActiveHold | undefined>(() => checkout(subject, id).hold);
  const [selected, setSelected] = useState(() => checkout(subject, id).pendingSeat || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [time, setTime] = useState(Date.now());
  const shape = detail?.sections.items.find(item => item.id === section);
  const remaining = hold ? Math.max(0, Math.ceil((Date.parse(hold.receipt.expiresAt) - time - hold.clockOffset) / 1000)) : 0;
  const clock = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');

  useEffect(() => {
    const control = new AbortController();
    get<Detail>('/events/' + id, undefined, control.signal).then(value => {
      setDetail(value);
      setSection(new URLSearchParams(location.search).get('section') || value.sections.items[0]?.id || '');
    }).catch(error => { if (!control.signal.aborted) setUnavailable(message(error)); });
    return () => control.abort();
  }, [id]);
  useEffect(() => {
    if (!section) return;
    const control = new AbortController();
    const path = '/events/' + id + '/sections/' + encodeURIComponent(section);
    all<LayoutSeat>(path + '/layout', control.signal)
      .then(setSeats).catch(error => { if (!control.signal.aborted) setUnavailable(message(error)); });
    return () => control.abort();
  }, [id, section]);
  useEffect(() => {
    if (!section) return;
    const control = new AbortController();
    const path = '/events/' + id + '/sections/' + encodeURIComponent(section);
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await all<Availability>(path + '/availability', control.signal);
        if (control.signal.aborted) return;
        setStates(new Map(status.map(seat => [seat.seatId, seat.state])));
        setUnavailable('');
      } catch (error) {
        if (!control.signal.aborted) setUnavailable(message(error));
      }
      if (!control.signal.aborted) timer = setTimeout(poll, 3000);
    }
    void poll();
    return () => { control.abort(); clearTimeout(timer); };
  }, [id, section, refresh]);
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  function changeSection(next: string) {
    setSection(next);
    setSeats([]);
    setStates(new Map());
    setSelected('');
    setUnavailable('');
    setError('');
  }

  async function holdSeat() {
    if (!selected || busy || !identity) return;
    const stored = checkout(subject, id);
    const key = stored.pendingSeat === selected && stored.holdKey ? stored.holdKey : crypto.randomUUID();
    saveCheckout(subject, id, { holdKey: key, pendingSeat: selected });
    setBusy(true);
    setError('');
    try {
      const { value, date } = await reserve(identity.token, key, id, selected);
      const serverNow = Number.isFinite(date) ? date : Date.parse(value.serverTime);
      const nextHold = { receipt: value, clockOffset: serverNow - Date.now() };
      saveCheckout(subject, id, { hold: nextHold });
      setTime(Date.now());
      setHold(nextHold);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        saveCheckout(subject, id, {});
        setSelected('');
      }
      setError(message(error));
    } finally {
      setBusy(false);
      setRefresh(value => value + 1);
    }
  }

  async function confirmHold() {
    if (!hold || !identity || busy) return;
    const key = checkout(subject, id).confirmKey || crypto.randomUUID();
    saveCheckout(subject, id, { hold, confirmKey: key });
    setBusy(true);
    setError('');
    try {
      const { value } = await confirm(identity.token, key, hold.receipt.id);
      saveCheckout(subject, id, {});
      location.assign('/bookings?id=' + value.id);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'HOLD_EXPIRED') {
        saveCheckout(subject, id, {});
        setHold(undefined);
        setSelected('');
        setRefresh(value => value + 1);
      }
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  return <main className="wrap inner">
    <a className="back" href="/">← All events</a>
    <p className="eyebrow">SEAT SELECTION</p>
    <h1>{detail?.event.title ?? 'Choose your seat'}</h1>
    {detail && <p className="muted">{dateLabel(detail.event.startsAt)} IST · {detail.event.venue}, {detail.event.city}</p>}
    {unavailable && <p className="error" role="alert">{unavailable}</p>}
    <div className="checkout-grid">
      <section className="panel">
        <div className="section-head"><h2>Seat map</h2><button className="secondary" onClick={() => setRefresh(value => value + 1)}>Refresh seats</button></div>
        <div className="section-buttons" role="group" aria-label="Sections">
          {detail?.sections.items.map(item => <button key={item.id} className="secondary" aria-pressed={item.id === section}
            onClick={() => changeSection(item.id)}>{item.name}</button>)}
        </div>
        {shape && seats.length > 0
          ? <SeatMap seats={seats} states={states} selected={hold?.receipt.seatId || selected}
              select={setSelected} columns={shape.columns} disabled={busy || !!hold} />
          : <p role="status">Loading seats…</p>}
      </section>
      <section className="panel order">
        <h2>Checkout</h2>
        <p className="muted">{hold ? hold.receipt.seatId : selected || 'Choose a seat on the map.'}</p>
        {!identity && <p>Choose a demo customer in the header to continue.</p>}
        {hold && <>
          <p className="eyebrow">{remaining > 0 ? 'TIME LEFT ON HOLD' : 'HOLD EXPIRED'}</p>
          <time className="countdown" dateTime={hold.receipt.expiresAt}>{clock}</time>
        </>}
        {error && <p className="error" role="alert">{error}</p>}
        {hold ? <>
          <button className="primary" disabled={!identity || busy || (!remaining && !checkout(subject, id).confirmKey)}
            onClick={confirmHold}>{busy ? 'Confirming…' : 'Confirm booking'}</button>
          {!remaining && !checkout(subject, id).confirmKey && <button className="secondary"
            onClick={() => { saveCheckout(subject, id, {}); setHold(undefined); setSelected(''); setRefresh(value => value + 1); }}>Choose another seat</button>}
        </> : <button className="primary" disabled={!identity || !selected || busy}
          onClick={holdSeat}>{busy ? 'Holding…' : 'Hold seat'}</button>}
        <p className="fine-print">Simulated checkout · No payment required</p>
      </section>
    </div>
  </main>;
}
