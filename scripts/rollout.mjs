import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const [newTag] = process.argv.slice(2);
if (!newTag || !/^[0-9a-f]{7,40}$/.test(newTag)) throw new Error('Usage: node scripts/rollout.mjs <local-compatible-sha>');
const local = resolve('.local/bin/kind' + (process.platform === 'win32' ? '.exe' : ''));
const kind = process.env.KIND || (existsSync(local) ? local : 'kind');
const prefix = ['--context', 'kind-lastcall', '-n', 'lastcall'];
const base = process.env.BASE_URL || 'http://127.0.0.1:8080';
const event = '70698082-cd9f-481f-aae4-352f8e077701';
const url = base + '/api/events/' + event + '/sections/FLOOR/availability';
const run = promisify(execFile);
const k = async (...args) => (await run('kubectl', [...prefix, ...args])).stdout.trim();
const status = name => k('rollout', 'status', 'deployment/' + name, '--timeout=120s');
const image = () => k('get', 'deployment/booking', '-o', 'jsonpath={.spec.template.spec.containers[0].image}');
const data = { requests: 0, errors: 0, statuses: {} };
let stop = false;

async function poll() {
  while (!stop) {
    let outcome;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      outcome = response.status;
      if (response.ok && !(await response.json()).items?.length) outcome = 'unexpected-body';
      if (!response.ok) await response.body?.cancel();
    } catch {
      outcome = 'transport';
    }
    data.requests++;
    data.statuses[outcome] = (data.statuses[outcome] || 0) + 1;
    if (outcome !== 200) data.errors++;
    await sleep(70);
  }
}

const original = await image();
const target = 'lastcall/booking:' + newTag;
assert.notEqual(original, target, 'Use a different, schema-compatible build');
await run(kind, ['load', 'docker-image', '--name', 'lastcall', target]);
await k('scale', 'deployment/booking', '--replicas=2');
await status('booking');
const token = await fetch(base + '/api/demo/token', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ subject: 'demo-alex' }) }).then(result => result.json());
const headers = { Authorization: 'Bearer ' + token.token };
const existing = await fetch(base + '/api/me/tickets', { headers }).then(response => response.json());
const baseline = existing.items?.[0]
  ? { bookingId: existing.items[0].bookingId, ticketId: existing.items[0].id }
  : JSON.parse((await run(process.execPath, ['scripts/smoke.mjs'])).stdout);
const traffic = Array.from({ length: 4 }, poll);
let rolloutSeconds;
let rollbackSeconds;
try {
  let start = Date.now();
  await k('set', 'image', 'deployment/booking', 'booking=' + target);
  await status('booking');
  assert.equal(await image(), target);
  rolloutSeconds = (Date.now() - start) / 1000;
  start = Date.now();
  await k('rollout', 'undo', 'deployment/booking');
  await status('booking');
  assert.equal(await image(), original);
  rollbackSeconds = (Date.now() - start) / 1000;
} finally {
  stop = true;
  await Promise.all(traffic);
}

const postgresPod = () => k('get', 'pods', '-l', 'app=postgres', '-o', 'jsonpath={.items[0].metadata.uid}');
const before = await postgresPod();
let start = Date.now();
await k('rollout', 'restart', 'deployment/postgres');
await status('postgres');
const restartSeconds = (Date.now() - start) / 1000;
assert.notEqual(await postgresPod(), before);
async function recover(path) {
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const response = await fetch(base + path, { headers, signal: AbortSignal.timeout(3000) });
      if (response.ok) return await response.json();
      await response.body?.cancel();
    } catch {
      // Booking and Ticket can briefly hold stale database connections after a PostgreSQL restart.
    }
    await sleep(400);
  }
  throw new Error('The persisted resource did not become readable through the gateway: ' + path);
}

const receipt = await recover('/api/bookings/' + baseline.bookingId);
const tickets = await recover('/api/me/tickets?bookingId=' + baseline.bookingId);
assert.equal(receipt.id, baseline.bookingId);
assert.deepEqual(tickets.items.map(ticket => ticket.id), [baseline.ticketId]);
console.log(JSON.stringify({ original, rolledImage: target, replicas: 2, traffic: data,
  rolloutSeconds, rollbackSeconds, postgresRestartSeconds: restartSeconds, receiptAndTicketPersisted: true }));
assert.equal(data.errors, 0);
