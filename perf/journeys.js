import http from 'k6/http';
import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';

const base = __ENV.BASE_URL || 'http://127.0.0.1:8080';
const run = __ENV.RUN_ID;
const target = Number(__ENV.VUS || 100);
const offered = Number(__ENV.RATE || 0);
const warm = Number(__ENV.WARMUP_S || 45);
const measured = Number(__ENV.MEASURE_S || 300);
const seed = Number(__ENV.WORKLOAD_SEED || 271);
const users = new SharedArray('identities', () => JSON.parse(open('../.local/credentials.json')));
const shows = new SharedArray('fixture', () => JSON.parse(open('../.local/' + run + '-shows.json')));
const durations = new Trend('route_latency', true);
const errors = new Rate('unexpected_error');
const confirms = new Counter('confirm_success');
const starts = new Counter('journey_starts');
const completed = new Counter('journey_completed');
const conflicts = new Counter('expected_conflict');
const noInventory = new Counter('fresh_inventory_exhausted');
const lag = new Trend('ticket_issuance_ms');
const requestStart = new Counter('request_started');
const requestEnd = new Counter('request_finished');

if (!run || users.length < target || !shows.length || !shows[0].sections.length) throw new Error('Incomplete fixtures');
if (!(target > 0 && target <= users.length && warm >= 0 && measured >= 60 && offered >= 0)) throw new Error('Invalid stage settings');

const stage = offered ? {
  executor: 'constant-arrival-rate', rate: offered, timeUnit: '1s',
  preAllocatedVUs: target, maxVUs: target, duration: (warm + measured) + 's', gracefulStop: '20s',
} : {
  executor: 'ramping-vus', startVUs: 0,
  stages: [{ target, duration: warm + 's' }, { target, duration: measured + 's' }], gracefulRampDown: '0s', gracefulStop: '20s',
};
const reads = ['events', 'detail', 'availability', 'bookings', 'booking', 'tickets'];
const gate = threshold => ({ threshold, abortOnFail: !__ENV.TICKET_OUTAGE, delayAbortEval: (warm + 60) + 's' });
const thresholds = Object.fromEntries(reads.map(route => [
  'route_latency{route:' + route + ',phase:measured,outcome:success}', [gate('p(95)<=300')],
]));
for (const route of ['hold', 'confirm']) thresholds['route_latency{route:' + route + ',phase:measured,outcome:success}'] = [gate('p(95)<=750')];
thresholds['unexpected_error{phase:measured}'] = [{ threshold: 'rate<0.01', abortOnFail: true, delayAbortEval: (warm + 60) + 's' }];
thresholds['ticket_issuance_ms{phase:measured}'] = [gate('p(95)<=5000')];
thresholds['confirm_success{phase:measured}'] = ['count>0'];
thresholds['fresh_inventory_exhausted{phase:measured}'] = [{ threshold: 'count==0', abortOnFail: true }];
if (offered) thresholds.dropped_iterations = ['count==0'];

export const options = {
  scenarios: { journey: stage }, thresholds,
  systemTags: ['name', 'status', 'error_code', 'scenario'],
  summaryTrendStats: ['count', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  batch: 4, batchPerHost: 4, maxRedirects: 0, discardResponseBodies: false,
};

let latestMinute = -1;
let shown = false;
let warmed = false;
function elapsed() {
  return (Date.now() - exec.scenario.startTime) / 1000;
}
function phase() {
  const second = elapsed();
  return second < warm ? 'warmup' : second < warm + measured ? 'measured' : 'drain';
}
function randomStream(number) {
  let state = (Math.imul(number + 1, 2654435761) + seed) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function progress(subject) {
  const current = Math.floor((elapsed() - warm) / 60);
  if (phase() === 'measured' && current !== latestMinute) {
    latestMinute = current;
    console.log('progress ' + current + ' ' + subject);
  }
}
function api(user, route, path, validate, { method = 'GET', body, key, hot = false } = {}) {
  const tags = { phase: phase(), route };
  requestStart.add(1, tags);
  const headers = user ? { Authorization: 'Bearer ' + user.token } : {};
  if (key) headers['Idempotency-Key'] = key;
  if (body) headers['Content-Type'] = 'application/json';
  const response = http.request(method, base + '/api' + path, body && JSON.stringify(body),
    { headers, tags: { ...tags, name: route }, timeout: '5s' });
  requestEnd.add(1, tags);
  let payload;
  try { payload = response.json(); } catch { payload = null; }
  const success = (method === 'GET' ? response.status === 200 : response.status === 201)
    && payload !== null && validate(payload);
  const expected = hot && response.status === 409 && ['SEAT_HELD', 'SEAT_SOLD'].includes(payload?.code);
  const outcome = success ? 'success' : expected ? 'conflict' : 'error';
  durations.add(response.timings.duration, { ...tags, outcome });
  const failure = success || expected ? 'none' : response.status === 0 ? 'transport-' + response.error_code
    : response.status === 409 ? 'unexpected-conflict' : response.status === 200 || response.status === 201 ? 'body'
    : 'http-' + response.status;
  errors.add(outcome === 'error', { ...tags, failure });
  if (expected) conflicts.add(1, tags);
  if (route === 'hold' && !hot && response.status === 409) noInventory.add(1, tags);
  return success ? payload : null;
}
const isItems = value => Array.isArray(value.items);
const getPath = (show, section) => '/events/' + show.id + '/sections/' + section.id + '/availability';
function freshSeat(ordinal) {
  const show = shows[ordinal % shows.length];
  const withinShow = Math.floor(ordinal / shows.length);
  const count = show.sections.length - 1;
  const section = show.sections[withinShow % count];
  const position = Math.floor(withinShow / count);
  if (position >= section.rows * section.columns) return null;
  return { show, section, seat: seatId(section, position) };
}
function seatId(section, position) {
  const row = Math.floor(position / section.columns) + 1;
  const col = position % section.columns + 1;
  return section.id + '-R' + String(row).padStart(2, '0') + '-C' + String(col).padStart(2, '0');
}

export default function () {
  const user = users[exec.vu.idInTest - 1];
  const number = exec.scenario.iterationInTest;
  const random = randomStream(number);
  const think = () => sleep(2 + random() * 3);
  if (!shown) {
    if (exec.vu.idInTest === 1) console.log('scenario_start ' + exec.scenario.startTime);
    console.log('started ' + user.subject);
    sleep(random() * 0.75);
    shown = true;
  }
  if (!warmed && phase() === 'measured') {
    console.log('plateau ' + user.subject);
    warmed = true;
  }
  const bucket = (number * 37 + seed) % 100;
  const journey = bucket < 70 ? 'discover' : bucket < 90 ? 'account' : 'book';
  starts.add(1, { phase: phase(), journey });
  let complete;

  if (journey === 'discover') {
    const show = shows[Math.floor(random() * shows.length)];
    const section = show.sections[Math.floor(random() * show.sections.length)];
    const list = api(null, 'events', '/events?run=' + run, value => isItems(value) && value.items.some(e => e.id === show.id));
    if (list) {
      think();
      const detail = api(null, 'detail', '/events/' + show.id, value => value.event?.id === show.id && isItems(value.sections));
      if (detail) {
        think();
        complete = api(null, 'availability', getPath(show, section), value => isItems(value) && value.items.length > 0 &&
          value.items.every(item => ['AVAILABLE', 'HELD', 'BOOKED'].includes(item.state) && Object.keys(item).length === 2));
      }
    }
  } else if (journey === 'account') {
    const bookings = api(user, 'bookings', '/me/bookings?limit=1', value => isItems(value) && !!value.items[0]?.id);
    if (bookings) {
      think();
      const id = bookings.items[0].id;
      if (bucket % 2) complete = api(user, 'booking', '/bookings/' + id, value => value.id === id);
      else complete = api(user, 'tickets', '/me/tickets?bookingId=' + id, isItems);
      if (complete) progress(user.subject);
    }
  } else {
    const hot = bucket >= 98;
    const ordinal = Math.floor(number / 100) * 8 + bucket - 90;
    const show = shows[hot ? Math.floor(random() * shows.length) : 0];
    const contested = show.sections[show.sections.length - 1];
    const destination = hot ? { show, section: contested, seat: seatId(contested, number % contested.columns) }
      : freshSeat(ordinal);
    if (!destination) {
      noInventory.add(1, { phase: phase() });
      return;
    }
    const eventId = destination.show.id;
    const available = api(null, 'availability', getPath(destination.show, destination.section),
      value => isItems(value) && value.items.some(item => item.seatId === destination.seat));
    if (available) {
      think();
      const key = run + '-' + number;
      const hold = api(user, 'hold', '/holds', value => value.eventId === eventId && value.seatId === destination.seat &&
        !!value.id && Date.parse(value.expiresAt) > Date.parse(value.serverTime),
        { method: 'POST', key, hot, body: { eventId, seatId: destination.seat } });
      if (hold) {
        think();
        const booking = api(user, 'confirm', '/holds/' + hold.id + '/confirm', value =>
          value.eventId === eventId && value.seatId === destination.seat && value.holdId === hold.id && !!value.id,
          { method: 'POST', key });
        if (booking) {
          confirms.add(1, { phase: phase() });
          progress(user.subject);
          think();
          for (let attempt = 0; attempt < 4; attempt++) {
            const receipt = api(user, 'tickets', '/me/tickets?bookingId=' + booking.id,
              value => isItems(value) && value.items.length <= 1 && value.items.every(ticket =>
                ticket.bookingId === booking.id && ticket.showId === eventId && ticket.seatId === destination.seat));
            if (!receipt) break;
            if (receipt.items[0]) {
              lag.add(Date.parse(receipt.items[0].issuedAt) - Date.parse(booking.confirmedAt), { phase: phase() });
              complete = receipt;
              break;
            }
            if (attempt < 3) think();
          }
        }
      }
    }
  }
  if (complete) completed.add(1, { phase: phase(), journey });
  think();
}
