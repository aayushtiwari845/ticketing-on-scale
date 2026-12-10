import { useEffect, useState } from 'react';
import { dateLabel, get, message, type Page, type Show } from './api';

export default function Events() {
  const [shows, setShows] = useState<Show[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const control = new AbortController();
    get<Page<Show>>('/events', undefined, control.signal)
      .then(data => setShows(data.items))
      .catch(error => { if (!control.signal.aborted) setError(message(error)); })
      .finally(() => { if (!control.signal.aborted) setLoading(false); });
    return () => control.abort();
  }, []);
  const featured = shows[0];

  return <>
    <section className="hero">
      <div className="hero-inner">
        <p className="eyebrow"><span className="live-dot" /> LIVE EVENTS</p>
        <h1>Good nights<br />start <em>here.</em></h1>
        <p>Find a live show. Pick your seat.<br />Get your ticket in minutes.</p>
        {featured && <a className="primary" href={'/events/' + featured.id}>Explore {featured.title} <span aria-hidden="true">↗</span></a>}
      </div>
      {featured && <div className="hero-caption"><strong>{featured.title}</strong><span>{featured.venue}, {featured.city}</span></div>}
    </section>
    <section className="wrap listings" aria-labelledby="events-title">
      <div className="section-head"><div><p className="eyebrow">THE LINEUP</p><h2 id="events-title">Upcoming events</h2></div>
        {shows.length > 0 && <span className="muted">{shows.length} shows</span>}
      </div>
      {loading && <p role="status">Loading events…</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {!loading && !error && !shows.length && <p>No shows are listed yet.</p>}
      <div className="event-grid">
        {shows.map((show, index) => <article className="event-card" key={show.id}>
          <a href={'/events/' + show.id} aria-label={'View seats for ' + show.title}>
            <div className={'card-art art-' + index}><span>{show.subtitle}</span></div>
            <div className="card-body">
              <p className="event-date">{dateLabel(show.startsAt)}</p>
              <h3>{show.title}</h3><p>{show.venue} · {show.city}</p>
              <span className="card-link">View seats <span aria-hidden="true">↗</span></span>
            </div>
          </a>
        </article>)}
      </div>
    </section>
  </>;
}
