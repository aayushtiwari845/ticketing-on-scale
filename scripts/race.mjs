import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = process.env.BASE_URL || 'http://127.0.0.1:8080';
const { demo: [show] } = JSON.parse(readFileSync('contracts/fixtures.json'));
const users = JSON.parse(readFileSync('.local/credentials.json')).slice(0, 100);
assert.equal(new Set(users.map(user => user.subject)).size, 100);
const eventId = process.env.RACE_EVENT || show.id;
const seatId = process.env.RACE_SEAT || 'RACE-R01-C01';
const run = crypto.randomUUID();

async function command(user, path, key, body) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + user.token, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.json() };
}
const results = await Promise.all(users.map(user => command(user, '/api/holds', run, { eventId, seatId })));
assert.equal(results.filter(r => r.status === 201).length, 1);
assert.equal(results.filter(r => r.status === 409 && r.body.code === 'SEAT_HELD').length, 99);
const index = results.findIndex(result => result.status === 201);
const hold = results[index].body;
const path = '/api/holds/' + hold.id + '/confirm';
const first = await fetch(base + path, {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + users[index].token, 'Idempotency-Key': run },
  signal: AbortSignal.timeout(15000),
});
assert.equal(first.status, 201);
await first.body.cancel();
const replay = await command(users[index], path, run);
const fresh = await command(users[index], path, run + '-fresh');
assert.equal(replay.status, 201);
assert.equal(fresh.status, 200);
assert.deepEqual(replay.body, fresh.body);
const wrongOwner = await fetch(base + '/api/bookings/' + replay.body.id, {
  headers: { Authorization: 'Bearer ' + users[(index + 1) % 100].token },
});
assert.equal(wrongOwner.status, 404);
console.log(JSON.stringify({ contenders: 100, distinctWinners: 1, conflicts: 99, eventId, seatId,
  bookingId: replay.body.id, replayMatchesFreshReceipt: true, unauthorizedRead: wrongOwner.status }));
