import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const show = '70698082-cd9f-481f-aae4-352f8e077701';
const base = process.env.BASE_URL || 'http://127.0.0.1:8080';
const root = resolve(import.meta.dirname, '../..');
function ticketWorker(enable: boolean) {
  if (process.env.TICKET_CONTROL === 'kind') {
    execFileSync('kubectl', ['--context', 'kind-lastcall', '-n', 'lastcall', 'scale', 'deployment/ticket',
      '--replicas=' + (enable ? '1' : '0')], { cwd: root });
    if (enable) execFileSync('kubectl', ['--context', 'kind-lastcall', '-n', 'lastcall', 'rollout', 'status',
      'deployment/ticket', '--timeout=45s'], { cwd: root });
    return;
  }
  execFileSync('docker', ['compose', '-f', 'deploy/compose/compose.yaml', enable ? 'start' : 'stop', 'ticket'], { cwd: root });
}

test('two browsers race, confirmation survives refresh, and the ticket is issued once', async ({ browser }) => {
  const [alex, sam] = await Promise.all([browser.newContext({ baseURL: base }), browser.newContext({ baseURL: base })]);
  try {
    const [first, second] = await Promise.all([alex.newPage(), sam.newPage()]);
    await Promise.all([first.goto('/'), second.goto('/events/' + show)]);
    await expect(first.getByRole('heading', { name: 'Upcoming events' })).toBeVisible();
    await Promise.all([first.getByRole('link', { name: 'View seats for Afterglow' }).click(),
      second.locator('select').selectOption('demo-sam')]);
    await first.locator('select').selectOption('demo-alex');
    await expect(first.getByRole('heading', { name: 'Afterglow' })).toBeVisible();
    const seat = first.getByRole('button', { name: /FLOOR-R\d+-C\d+ available/ }).first();
    await expect(seat).toBeEnabled();
    const name = (await seat.getAttribute('aria-label'))!;
    await Promise.all([seat.click(), second.getByRole('button', { name, exact: true }).click()]);
    const outcomes = await Promise.all([first, second].map(async page => {
      const received = page.waitForResponse(response => response.url().endsWith('/api/holds') &&
        response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Hold seat' }).click();
      return (await received).status();
    }));
    expect(outcomes.toSorted()).toEqual([201, 409]);
    const winner = outcomes[0] === 201 ? first : second;
    const loser = outcomes[0] === 201 ? second : first;
    await expect(loser.getByRole('alert')).toContainText('Another customer got this seat first');
    await expect(winner.locator('time')).toBeVisible();
    await winner.reload();
    await winner.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(winner.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
    await expect(winner.getByLabel('Issued ticket')).toBeVisible({ timeout: 25_000 });
    const issued = await winner.getByLabel('Issued ticket').locator('code').textContent();
    await winner.reload();
    await expect(winner.getByLabel('Issued ticket').locator('code')).toHaveText(issued!);
  } finally {
    await Promise.all([alex.close(), sam.close()]);
  }
});

test('confirmed booking survives a stopped ticket worker', async ({ page }) => {
  test.skip(!process.env.TICKET_CONTROL, 'Set TICKET_CONTROL=compose or kind for the outage test.');
  await page.goto('/events/' + show);
  await page.locator('select').selectOption('demo-alex');
  const seat = page.getByRole('button', { name: /FLOOR-R\d+-C\d+ available/ }).first();
  await expect(seat).toBeEnabled();
  await seat.click();
  await page.getByRole('button', { name: 'Hold seat' }).click();
  await expect(page.locator('time')).toBeVisible();
  ticketWorker(false);
  try {
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Preparing ticket' })).toBeVisible();
  } finally {
    ticketWorker(true);
  }
  await expect(page.getByLabel('Issued ticket')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Issued ticket')).toHaveCount(1);
});
