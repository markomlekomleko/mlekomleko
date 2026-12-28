// Findings of the 28 Dec 2026 security test: public endpoints without a limit and
// malformed input that used to end in a 500.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { call, count, env, line, setup, teardown, worker } from './qa-harness.mjs';

beforeEach(() => setup());
afterEach(teardown);

const cart = (cartId, email = 'zrtva@example.test') => ({ cartId, emailConsent: true, email, items: [line()] });

test('one address receives at most three cart reminders a day, whoever asks', async () => {
  const statuses = [];
  for (let i = 0; i < 5; i += 1) statuses.push((await call('/api/cart/recovery', { method: 'POST', body: cart(`korpa-test-${i}`), ip: `198.51.100.${i + 1}` })).status);
  assert.deepEqual(statuses, [201, 201, 201, 429, 429]);
  assert.equal(count('outbox', "topic = 'cart.recovery.requested'"), 3);
  // Updating a cart that already has its reminder is not a new one.
  assert.equal((await call('/api/cart/recovery', { method: 'POST', body: cart('korpa-test-0'), ip: '198.51.100.90' })).status, 201);
});

test('one client cannot fill the analytics table', async () => {
  const body = { consent: true, eventName: 'page_view', anonymousId: 'a', sessionId: 'b', path: '/' };
  let last;
  for (let i = 0; i < 601; i += 1) last = await call('/api/events', { method: 'POST', body, ip: '198.51.100.7' });
  assert.equal(last.status, 429);
  assert.equal(count('analytics_events'), 600);
});

test('a chunked body is measured by the bytes received, not by its headers', async () => {
  const stream = new ReadableStream({ start(controller) {
    for (let i = 0; i < 4; i += 1) controller.enqueue(new TextEncoder().encode('a'.repeat(20_000)));
    controller.close();
  } });
  const response = await worker.fetch(new Request('http://localhost/api/events', { method: 'POST', headers: { origin: env.APP_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.8' }, body: stream, duplex: 'half' }), env, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(response.status, 413);
});

test('a malformed cookie means signed out, and a percent sign in a product address means not found', async () => {
  assert.equal((await call('/api/account', { cookie: 'x=%E0%A4%A' })).status, 401);
  assert.equal((await call('/api/products/%25%27')).status, 404);
});
