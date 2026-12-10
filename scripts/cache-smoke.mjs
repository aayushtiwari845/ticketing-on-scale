import assert from 'node:assert/strict';

const base = process.env.BASE_URL || 'http://127.0.0.1:8080';
const key = crypto.randomUUID();
async function read(path, headers) {
  const result = await fetch(base + '/api' + path, { headers, signal: AbortSignal.timeout(5000) });
  return { status: result.status, cache: result.headers.get('X-Catalog-Cache'), body: await result.text() };
}
const path = '/events?verification=' + key;
const first = await read(path);
const second = await read(path);
assert.equal(first.status, 200);
assert.equal(first.cache, 'MISS');
assert.equal(second.cache, 'HIT');
assert.equal(first.body, second.body);
const event = JSON.parse(first.body).items[0];
const availability = await read('/events/' + event.id + '/sections/FLOOR/availability');
assert.equal(availability.status, 200);
assert.equal(availability.cache, null);
const unauthorized = await read(path, { Authorization: 'Bearer invalid' });
assert.equal(unauthorized.status, 401);
assert.equal(unauthorized.cache, 'BYPASS');
console.log(JSON.stringify({ catalogFirstRead: first.cache, catalogRepeatRead: second.cache,
  availabilityCached: false, authenticatedRequestsBypass: true }));
