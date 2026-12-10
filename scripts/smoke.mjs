import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const base = process.env.BASE_URL || 'http://127.0.0.1:8080';
let token;

async function request(path, { body, key, status = 200, auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = 'Bearer ' + token;
  if (key) headers['Idempotency-Key'] = key;
  const response = await fetch(base + '/api' + path, {
    headers, body: body && JSON.stringify(body), method: body || key ? 'POST' : 'GET',
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, status, path + ' ' + response.status);
  return response.json();
}

const app = await fetch(base, { signal: AbortSignal.timeout(5000) });
assert.equal(app.status, 200);
assert.match(await app.text(), /<title>Last Call/);
const shows = await request('/events');
const show = shows.items[0];
assert.equal(show.title, 'Afterglow');
const detail = await request('/events/' + show.id);
const section = detail.sections.items.find(item => item.id === 'FLOOR');
const path = '/events/' + show.id + '/sections/' + section.id;
const [layout, availability] = await Promise.all([request(path + '/layout'), request(path + '/availability')]);
assert.deepEqual(layout.items.map(item => item.seatId), availability.items.map(item => item.seatId));
assert(availability.items.every(item => Object.keys(item).length === 2));
const seat = availability.items.find(item => item.state === 'AVAILABLE');
assert(seat, 'Smoke requires an unsold demo seat');
token = (await request('/demo/token', { body: { subject: 'demo-alex' } })).token;
const hold = await request('/holds', { auth: true, key: crypto.randomUUID(), status: 201,
  body: { eventId: show.id, seatId: seat.seatId } });
const confirm = '/holds/' + hold.id + '/confirm';
const command = { auth: true, key: crypto.randomUUID(), status: 201 };
const receipt = await request(confirm, command);
assert.deepEqual(await request(confirm, command), receipt);
assert.deepEqual(await request('/bookings/' + receipt.id, { auth: true }), receipt);
assert((await request('/me/bookings', { auth: true })).items.some(item => item.id === receipt.id));
const start = Date.now();
let tickets = [];
do {
  tickets = (await request('/me/tickets?bookingId=' + receipt.id, { auth: true })).items;
  if (tickets.length) break;
  await sleep(500);
} while (Date.now() - start < 30_000);
assert.equal(tickets.length, 1);
assert.equal(tickets[0].bookingId, receipt.id);
assert.equal(tickets[0].seatId, seat.seatId);
assert.equal(tickets[0].showId, show.id);
console.log(JSON.stringify({ bookingId: receipt.id, ticketId: tickets[0].id,
  seatId: seat.seatId, issuanceMs: Date.parse(tickets[0].issuedAt) - Date.parse(receipt.confirmedAt) }));
