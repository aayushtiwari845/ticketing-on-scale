import { createRoot } from 'react-dom/client';
import Events from './Events';
import Checkout from './Checkout';
import Bookings from './Bookings';
import { useSession } from './session';
import './style.css';

function App() {
  const session = useSession();
  const path = location.pathname;
  const event = /^\/events\/([a-f0-9-]{36})\/?$/.exec(path);
  const inBookings = path === '/bookings';
  return <>
    <header className="site-header">
      <div className="wrap nav">
        <a className="wordmark" href="/"><span className="mark" aria-hidden="true">↗</span> LAST CALL<span className="brand-dot">.</span></a>
        <nav aria-label="Main navigation">
          <a aria-current={!inBookings ? 'page' : undefined} href="/">Events</a>
          <a aria-current={inBookings ? 'page' : undefined} href="/bookings">My bookings</a>
        </nav>
        <label className="account"><span>Demo customer</span>
          <select value={session.identity?.subject || ''} disabled={session.working}
            onChange={e => { if (e.target.value === 'demo-alex' || e.target.value === 'demo-sam') void session.switchTo(e.target.value); }}>
            <option value="" disabled>Choose customer</option><option value="demo-alex">Alex</option><option value="demo-sam">Sam</option>
          </select>
        </label>
      </div>
      {session.error && <p className="wrap error" role="alert">{session.error}</p>}
    </header>
    {event ? <Checkout key={event[1] + session.identity?.subject} id={event[1]} identity={session.identity} />
      : inBookings ? <Bookings key={session.identity?.subject} identity={session.identity} />
      : path === '/' || path === '/events' ? <main><Events /></main>
      : <main className="wrap inner"><h1>Page unavailable</h1><a href="/">Browse events</a></main>}
    <footer className="wrap footer"><a className="wordmark" href="/">LAST CALL<span className="brand-dot">.</span></a>
      <span>Demo ticketing platform</span></footer>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
