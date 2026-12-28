import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@libsql/client';
import pg from 'pg';
import { postgresConfig } from '../../db/postgres-config.mjs';
import { postgresSql } from '../../db/postgres-sql.mjs';
import { migratePostgres } from '../../scripts/migrate-postgres.mjs';
import {prepareCustomerImport,applyCustomerImport} from '../../integrations/customer-import.mjs';

let server, client, directory, origin;
let pgClient, schema;
let migratedTableNames;
const postgresTestUrl = process.env.TEST_POSTGRES_URL;
let serverOutput = '';
const adminSecret = randomUUID();
const adminUsername = "runtime-admin@example.test";
let adminSession;
const cronSecret = randomUUID();

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mleko-vercel-test-'));
  const portProbe = createServer();
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  const url = pathToFileURL(join(directory, 'test.sqlite')).href;
  const env = {
    ...process.env, NODE_ENV: 'production', APP_ENV: 'local', AUTH_MODE: 'local', VERCEL: '',
    DEMO_LOGIN_ENABLED: 'true',
    APP_ORIGIN: origin, NEXT_PUBLIC_SITE_URL: origin,
    TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: '', DATABASE_URL: url,
    POSTGRES_URL: '', POSTGRES_PRISMA_URL: '', POSTGRES_URL_NON_POOLING: '', POSTGRES_SCHEMA: '',
    ADMIN_EMAIL: adminUsername, ADMIN_PASSWORD: adminSecret, ADMIN_SECRET: "ignored-legacy-key", ADMIN_LEGACY_ACCESS: "false", CRON_SECRET: cronSecret,
    PAYMENT_WEBHOOK_SECRET: randomUUID(), PAYMENT_PROVIDER: 'disabled', PAYMENT_MODE: 'disabled',
    BADI_MODE: 'mock', FISCAL_PROVIDER: '', FISCOMM_MODE: 'disabled', FISCOMM_API_KEY: '', EMAIL_MODE: 'console', WHATSAPP_MODE: 'queue', NEXT_PUBLIC_CLARITY_PROJECT_ID: '',
    ALLOW_PRODUCTION_INTEGRATIONS: 'false', GA4_API_SECRET: '', GA4_MEASUREMENT_ID: '', NEXT_PUBLIC_GA4_MEASUREMENT_ID: '', NEXT_PUBLIC_GTM_CONTAINER_ID: '', NEXT_PUBLIC_META_PIXEL_ID: '', META_CONVERSIONS_ACCESS_TOKEN: '', NEXT_PUBLIC_GOOGLE_ADS_ID: '',
  };
  const migration = spawnSync(process.execPath, ['scripts/migrate.mjs', '--local'], { env, encoding: 'utf8' });
  assert.equal(migration.status, 0, migration.stderr);
  client = createClient({ url });
  if (postgresTestUrl) {
    schema = 'mleko_test_' + randomUUID().replaceAll('-', '');
    pgClient = new pg.Client(postgresConfig(postgresTestUrl));
    await pgClient.connect();
    await migratePostgres({ url: postgresTestUrl, schema });
    await pgClient.query(`SET search_path TO "${schema}", pg_catalog`);
    // Verify every migrated table has the same column names as the SQLite source.
    const tables = (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != '__mleko_migrations'")).rows;
    migratedTableNames = [...tables.map(table => table.name), "__mleko_migrations"].sort();
    for (const { name } of tables) {
      const expected = (await client.execute(`PRAGMA table_info("${name}")`)).rows.map(row => row.name).sort();
      const actual = (await pgClient.query('SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2', [schema, name])).rows.map(row => row.column_name).sort();
      assert.deepEqual(actual, expected, `PostgreSQL columns for ${name}`);
    }
    for (const table of ['products', 'settings', 'bundles', 'bundle_items', 'promo_codes']) {
      const order = table === 'settings' ? 'key' : 'id';
      const clean = rows => rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !['created_at', 'updated_at'].includes(key))));
      const expected = clean((await client.execute(`SELECT * FROM "${table}" ORDER BY "${order}"`)).rows);
      const actual = clean((await pgClient.query(`SELECT * FROM "${table}" ORDER BY "${order}"`)).rows);
      assert.deepEqual(actual, expected, `PostgreSQL seed data for ${table}`);
    }
    assert.deepEqual(await migratePostgres({ url: postgresTestUrl, schema }), [], 'A second migration must change nothing.');
    client.close();
    client = {
      async execute(query) {
        const result = await pgClient.query(typeof query === 'string' ? query : { text: postgresSql(query.sql), values: query.args });
        for (const field of result.fields ?? []) if ([20, 1700].includes(field.dataTypeID)) {
          for (const row of result.rows) if (row[field.name] !== null) row[field.name] = Number(row[field.name]);
        }
        return result;
      },
      close() {},
    };
    env.POSTGRES_URL = process.env.TEST_POSTGRES_RUNTIME_URL || postgresTestUrl;
    env.POSTGRES_SCHEMA = schema;
    env.DATABASE_URL = '';
    env.TURSO_DATABASE_URL = '';
  }
  server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { serverOutput = (serverOutput + chunk).slice(-12000); });
  for (let attempt = 0; attempt < 200; attempt++) {
    if (server.exitCode !== null) throw new Error(`Next exited: ${serverOutput}`);
    try { const response = await fetch(`${origin}/api/admin/access`); if (response.ok) return; } catch { /* Server is starting. */ }
    await delay(100);
  }
  throw new Error(`Next did not start: ${serverOutput}`);
}, { timeout: 120000 });

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    const forced = setTimeout(() => server.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(forced);
  }
  client?.close();
  if (pgClient) {
    // This schema was generated by this test run; production tables are untouched.
    if (schema) await pgClient.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pgClient.end();
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function api(path, { admin = false, body, headers = {}, ...options } = {}) {
  if (admin && !adminSession) {
    const login = await api('/api/admin/access', { method: 'POST', body: { username: adminUsername, password: adminSecret } });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    adminSession = login.body.sessionToken;
  }
  const response = await fetch(origin + path, {
    ...options,
    headers: { origin, ...(admin ? { authorization: `Bearer ${adminSession}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

test('demo login has isolated sample data, secure sessions and no business side effects', async () => {
  assert.equal((await api('/api/auth/code')).body.demo, true);
  const counts = async () => Promise.all(['orders', 'subscriptions', 'delivery_orders', 'outbox'].map(async table =>
    Number((await client.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n)));
  const before = await counts();
  assert.equal((await api('/api/auth/demo', { method: 'POST', headers: { origin: 'https://wrong.example' } })).status, 403);
  const login = await api('/api/auth/demo', { method: 'POST', body: { email: 'somebody-else@example.test', customerId: 'other-customer' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.demo, true);
  assert.equal(login.body.sessionToken, undefined);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie };
  const account = await api('/api/account', { headers });
  assert.equal(account.status, 200, JSON.stringify(account.body));
  assert.equal(account.body.demo, true);
  assert.equal(account.body.customer.email, 'demo@example.invalid');
  assert.equal(account.body.subscriptions.length, 1);
  assert.ok(account.body.subscriptions[0].nextDeliveryDate > account.body.currentDate);
  assert.ok(account.body.deliveryHistory.every(delivery => delivery.date < account.body.currentDate));
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const stored = (await client.execute("SELECT token_hash FROM auth_tokens WHERE customer_id = 'mm-public-demo-customer'")).rows[0];
  assert.notEqual(stored.token_hash, token);
  assert.deepEqual(await counts(), before);
  for (const [path, method, body] of [
    ['/api/account', 'PATCH', { fullName: 'Changed' }],
    ['/api/account/subscriptions/demo-subscription', 'PATCH', { action: 'pause' }],
    ['/api/account/orders/demo-order', 'PATCH', {}],
    ['/api/account/refunds', 'POST', {}],
    ['/api/account/login-settings', 'PATCH', { action: 'disconnect' }],
    ['/api/account/whatsapp', 'POST', { phone: '+381601234567', consent: true }],
    ['/api/checkout', 'POST', {}],
  ]) {
    const result = await api(path, { method, body, headers });
    assert.equal(result.status, 403, `${path}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.error.code, 'DEMO_READ_ONLY', path);
  }
  const reserved = await api('/api/checkout', { method: 'POST', body: { customer: { email: 'DEMO@example.invalid' } }, headers: { 'idempotency-key': randomUUID() } });
  assert.equal(reserved.status, 403);
  assert.equal(reserved.body.error.code, 'DEMO_READ_ONLY');
  assert.equal((await api('/api/admin/customers', { headers })).status, 403);
  assert.deepEqual(await counts(), before);
  const second = await api('/api/auth/demo', { method: 'POST' });
  assert.equal(second.status, 200);
  const secondHeaders = { cookie: second.headers.get('set-cookie').split(';')[0] };
  assert.notEqual(secondHeaders.cookie, cookie);
  assert.equal((await api('/api/auth/logout', { method: 'POST', headers })).status, 200);
  assert.equal((await api('/api/account', { headers })).status, 401);
  assert.equal((await api('/api/account', { headers: secondHeaders })).status, 200);
  await client.execute("UPDATE auth_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE customer_id = 'mm-public-demo-customer'");
  assert.equal((await api('/api/account', { headers: secondHeaders })).status, 401);
});

test('production admin requires username and password; expired, revoked and rotated sessions fail', async () => {
  const access = await api('/api/admin/access', { headers: { 'x-forwarded-for': '127.0.0.1' } });
  assert.deepEqual(access.body, { authenticated: false, configured: true, mode: 'password' });
  assert.equal((await api('/api/admin/products')).status, 403);
  assert.equal((await api('/api/admin/products', { headers: { 'x-admin-secret': 'ignored-legacy-key' } })).status, 403);
  assert.equal((await api('/api/admin/access', { method: 'POST', headers: { origin: 'https://wrong.example' }, body: { username: adminUsername, password: adminSecret } })).status, 403);
  for (const body of [{ username: 'wrong', password: adminSecret }, { username: adminUsername, password: 'wrong' }]) {
    assert.equal((await api('/api/admin/access', { method: 'POST', body })).status, 403);
  }
  assert.deepEqual((await api('/api/admin/access', { admin: true })).body, { authenticated: true, configured: true, mode: 'password', role: 'owner' });
  const stored = (await client.execute('SELECT * FROM admin_sessions')).rows[0];
  assert.ok(stored.token_hash && stored.token_hash !== adminSession);
  await client.execute({ sql: 'UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?', args: ['2000-01-01T00:00:00.000Z', stored.token_hash] });
  assert.equal((await api('/api/admin/products', { admin: true })).status, 403);
  adminSession = null;
  await api('/api/admin/access', { admin: true });
  await client.execute("UPDATE admin_sessions SET credential_hash = 'rotated'");
  assert.equal((await api('/api/admin/products', { admin: true })).status, 403);
  adminSession = null;
  await api('/api/admin/access', { admin: true });
  const revokedToken = adminSession;
  assert.equal((await api('/api/admin/access', { admin: true, method: 'DELETE' })).status, 200);
  assert.equal((await api('/api/admin/products', { headers: { authorization: `Bearer ${revokedToken}` } })).status, 403);
  adminSession = null;
});

test('all ten admin sections load from the migrated database with no cache', async () => {
  for (const section of ['dashboard', 'products', 'orders', 'customers', 'subscriptions', 'deliveries', 'promos', 'bundles', 'settings', 'integrations']) {
    const result = await api(`/api/admin/${section}`, { admin: true });
    assert.equal(result.status, 200, `${section}: ${JSON.stringify(result.body)}`);
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
});

test('product edits persist and roll back when the audit statement fails', async () => {
  const product = (await api('/api/admin/products', { admin: true })).body.products[0];
  const changed = await api(`/api/admin/products/${product.id}`, { admin: true, method: 'PATCH', body: { name: 'Migraciona provera mleka', priceMinor: 27100 } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal((await api(`/api/products/${product.slug}`)).body.product.priceMinor, 27100);
  await client.execute(postgresTestUrl
    ? "CREATE FUNCTION test_audit_failure_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Test transaction rollback'; END; $$; CREATE TRIGGER test_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_audit_failure_guard()"
    : "CREATE TRIGGER test_audit_failure BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'Test transaction rollback'); END");
  try {
    const failed = await api(`/api/admin/products/${product.id}`, { admin: true, method: 'PATCH', body: { priceMinor: 29000 } });
    assert.equal(failed.status, 500);
    const row = (await client.execute({ sql: 'SELECT price_minor FROM products WHERE id = ?', args: [product.id] })).rows[0];
    assert.equal(row.price_minor, 27100, 'The product write must roll back with the failed audit insert.');
  } finally { await client.execute(postgresTestUrl ? 'DROP TRIGGER test_audit_failure ON audit_log' : 'DROP TRIGGER test_audit_failure'); }
});

test('checkout persists one cash order across an idempotent retry', async () => {
  const product = (await api('/api/products')).body.products[0];
  const items = [{ productId: product.id, quantity: 2, purchaseType: 'one_time' }];
  const quote = await api('/api/cart', { method: 'POST', body: { items } });
  assert.equal(quote.status, 200);
  const body = { items, paymentMethod: 'cash', customer: { email: 'migration@example.test', fullName: 'Test Kupac', phone: '+381600000000', addressLine1: 'Test ulica 1', city: 'Beograd', postalCode: '11000' } };
  const headers = { 'idempotency-key': randomUUID() };
  const first = await api('/api/checkout', { method: 'POST', headers, body });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.order.totalMinor, quote.body.totalMinor);
  const repeated = await api('/api/checkout', { method: 'POST', headers, body });
  assert.equal(repeated.status, 201);
  assert.equal(repeated.body.order.id, first.body.order.id);
  assert.equal((await client.execute('SELECT COUNT(*) AS count FROM orders')).rows[0].count, 1);
});

test('raw card data is rejected and security headers survive the runtime migration', async () => {
  const result = await api('/api/checkout', { method: 'POST', body: { payment: { cardNumber: '4111111111111111' } } });
  assert.equal(result.status, 422);
  assert.equal(result.body.error.code, 'CARD_DATA_REJECTED');
  assert.equal(result.headers.get('x-frame-options'), 'DENY');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.match(result.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.ok(result.headers.get('x-request-id'));
});

test('cron denies missing or wrong secrets and HEAD never runs jobs', async () => {
  for (const headers of [{}, { authorization: 'Bearer wrong' }]) {
    assert.equal((await api('/api/jobs/scheduled', { headers })).status, 401);
  }
  const head = await fetch(origin + '/api/jobs/scheduled', { method: 'HEAD', headers: { authorization: `Bearer ${cronSecret}` } });
  assert.equal(head.status, 405);
  assert.equal((await client.execute('SELECT COUNT(*) AS count FROM deliveries')).rows[0].count, 0);
  const headers = { authorization: `Bearer ${cronSecret}` };
  const first = await api('/api/jobs/scheduled', { headers });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.ok, true);
  const count = (await client.execute('SELECT COUNT(*) AS count FROM deliveries')).rows[0].count;
  assert.ok(count > 0);
  assert.equal((await api('/api/jobs/scheduled', { headers })).status, 200);
  assert.equal((await client.execute('SELECT COUNT(*) AS count FROM deliveries')).rows[0].count, count);
});

test('Next renders the admin gate and real public product pages', async () => {
  const admin = await fetch(origin + '/admin');
  const html = await admin.text();
  assert.equal(admin.status, 200);
  assert.ok(!html.includes(adminSecret));
  assert.ok(!html.includes('Nisu učitane sekcije:'));
  const product = (await api('/api/products')).body.products[0];
  const page = await fetch(origin + '/proizvodi/' + product.slug);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes(product.name));
  const missing = await fetch(origin + '/proizvodi/nepostojeci-proizvod');
  const missingHtml = await missing.text();
  // Next's root loading boundary can send headers before product lookup finishes.
  // Streamed notFound responses use 200 + noindex; non-streamed responses use 404.
  assert.ok([200, 404].includes(missing.status));
  assert.match(missingHtml, /Ова страница не постоји/); // unprefixed URLs are Cyrillic
  assert.match(missingHtml, /<meta name="robots" content="noindex/);
  assert.equal((await api('/api/products/nepostojeci-proizvod')).status, 404);
});

test('the redesigned homepage ships the headline, the poster and purchase navigation in the first HTML', async () => {
  const response = await fetch(origin + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  // The first slide is server-rendered: its headline, photograph and link need no script.
  assert.match(html, /<h1[^>]*id="hero-title"[^>]*>Млеко које знаш/);
  assert.match(html, /\/images\/hero\/mleko-koje-znas\.webp/);
  assert.match(html, /href="\/prodavnica"/);
  assert.match(html, /Изабери своје млеко/);
  assert.match(html, /id="offer-title"/);
  assert.match(html, /id="faq-home-title"/);
  for (const asset of ['/images/hero/mleko-koje-znas.webp', '/images/farma.webp']) {
    const image = await fetch(origin + asset);
    assert.equal(image.status, 200, asset);
    assert.match(image.headers.get('content-type'), /^image\//, asset);
  }
});

test('subscription checkout, account login and versioned pause work with persistent data', async () => {
  const product = (await api('/api/products')).body.products[0];
  const email = 'subscription-migration@example.test';
  const checkout = await api('/api/checkout', {
    method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { items: [{ productId: product.id, quantity: 2, purchaseType: 'subscription', cadence: 'weekly' }], paymentMethod: 'cash',
      customer: { email, fullName: 'Test Pretplatnik', phone: '+381600000000', addressLine1: 'Test 2', city: 'Beograd', postalCode: '11000' } },
  });
  assert.equal(checkout.status, 201, JSON.stringify(checkout.body));
  const challenge = await api('/api/auth/register', { method: 'POST', body: { email, password: 'native-runtime-test-password' } });
  assert.equal(challenge.status, 202, JSON.stringify(challenge.body));
  const proof = { challengeId: challenge.body.challengeId, code: challenge.body.localDevelopment.code };
  const login = await api('/api/auth/code/verify', { method: 'POST', body: proof });
  assert.equal(login.status, 200);
  assert.equal((await api('/api/auth/code/verify', { method: 'POST', body: proof })).status, 401);
  const headers = { cookie: login.headers.get('set-cookie').split(';')[0], origin };
  const account = await api('/api/account', { headers });
  assert.equal(account.status, 200);
  const subscription = account.body.subscriptions[0];
  assert.equal(subscription.version, 1);
  const paused = await api(`/api/account/subscriptions/${subscription.id}`, {
    method: 'PATCH', headers: { ...headers, 'idempotency-key': randomUUID() },
    body: { action: 'pause', expectedVersion: 1, pauseUntil: new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10) },
  });
  assert.equal(paused.status, 200, JSON.stringify(paused.body));
  const updated = (await api('/api/account', { headers })).body.subscriptions[0];
  assert.equal(updated.status, 'paused');
  assert.equal(updated.version, 2);
  const stale = await api(`/api/account/subscriptions/${subscription.id}`, {
    method: 'PATCH', headers: { ...headers, 'idempotency-key': randomUUID() }, body: { action: 'resume', expectedVersion: 1 },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'SUBSCRIPTION_VERSION_CONFLICT');
  for (const section of ['dashboard', 'customers', 'subscriptions']) assert.equal((await api(`/api/admin/${section}`, { admin: true })).status, 200);
});

test('migration preserves append-only history and foreign keys', async () => {
  await assert.rejects(client.execute("UPDATE audit_log SET action = 'changed'"), /append-only/);
  await assert.rejects(client.execute('DELETE FROM outbox'), /cannot be deleted/);
  await assert.rejects(client.execute("INSERT INTO auth_tokens (id, customer_id, email, token_hash, kind, expires_at) VALUES ('invalid-fk', 'missing-customer', 'invalid@example.test', 'invalid-hash', 'session', '2099-01-01')"), /foreign key/i);
});

test('Supabase public roles have no access to commerce tables', { skip: !postgresTestUrl }, async () => {
  const tables = (await pgClient.query('SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname=$1', [schema])).rows;
  assert.deepEqual(tables.map(table => table.tablename).sort(), migratedTableNames);
  assert.ok(tables.some(table => table.tablename === "admin_sessions"));
  assert.ok(tables.every(table => table.rowsecurity));
  const grants = await pgClient.query("SELECT table_name FROM information_schema.role_table_grants WHERE table_schema=$1 AND grantee IN ('anon', 'authenticated', 'PUBLIC')", [schema]);
  assert.equal(grants.rowCount, 0);
});


test('order confirmations export saved items and totals; protected downloads reject anonymous callers', async () => {
  const order = (await api('/api/admin/orders', { admin: true })).body.orders[0];
  const path = `/api/admin/orders/${order.id}/export`;
  assert.equal((await fetch(origin + path)).status, 403);
  assert.equal((await api(path + '?format=pdf', { admin: true })).status, 422);
  assert.equal((await api('/api/admin/orders/missing/export', { admin: true })).status, 404);
  const headers = { authorization: `Bearer ${adminSession}` };
  const csv = await fetch(origin + path + '?format=csv', { headers });
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('cache-control'), 'no-store');
  assert.match(csv.headers.get('content-disposition'), /attachment/);
  const text = await csv.text();
  assert.ok(text.includes(order.order_number));
  assert.ok(text.includes('Cena po jedinici (RSD)'));
  assert.ok(text.includes(String(order.total_minor / 100)));
  const workbook = await fetch(origin + path + '?format=xlsx', { headers });
  const bytes = Buffer.from(await workbook.arrayBuffer());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.ok(bytes.includes(Buffer.from('name="Potvrda"')));
  assert.ok(bytes.includes(Buffer.from('name="Stavke"')));
  assert.ok(bytes.includes(Buffer.from(order.order_number)));
  assert.ok(bytes.includes(Buffer.from(`<v>${order.total_minor / 100}</v>`)));
});

test('admin login attempts are rate limited', async () => {
  for (let attempt = 0; attempt < 11; attempt++) {
    const response = await api('/api/admin/access', { method: 'POST', headers: { 'x-real-ip': '192.0.2.200' }, body: { username: adminUsername, password: 'wrong' } });
    assert.equal(response.status, attempt < 10 ? 403 : 429);
  }
});

test('catalog CRUD handles bundles, duplicate slugs, invalid lines and product archival', async () => {
  const suffix = randomUUID();
  const payload = { slug: `catalog-${suffix}`, name: 'Provera kataloga', unitLabel: '1 L', priceMinor: 35050, subscriptionPriceMinor: 33025, costMinor: 12050, packagingCostMinor: 505 };
  const created = await api('/api/admin/products', { admin: true, method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body.product;
  assert.equal((await api('/api/admin/products', { admin: true, method: 'POST', body: payload })).status, 409);
  const changed = await api(`/api/admin/products/${product.id}`, { admin: true, method: 'PATCH', body: { ...payload, name: 'Izmenjeni proizvod', priceMinor: 39999 } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.product.priceMinor, 39999);
  const bundlePayload = { slug: `bundle-${suffix}`, name: 'Provera paketa', items: [{ productId: product.id, quantity: 2, purchaseType: 'one_time' }] };
  const createdBundle = await api('/api/admin/bundles', { admin: true, method: 'POST', body: bundlePayload });
  assert.equal(createdBundle.status, 201, JSON.stringify(createdBundle.body));
  const bundle = createdBundle.body.bundle;
  assert.equal(bundle.perDeliveryMinor, 79998);
  assert.equal((await api('/api/admin/bundles', { admin: true, method: 'POST', body: bundlePayload })).status, 409);
  const invalid = await api(`/api/admin/bundles/${bundle.id}`, { admin: true, method: 'PATCH', body: { items: [{ productId: 'missing', quantity: 1, purchaseType: 'one_time' }] } });
  assert.equal(invalid.status, 409, JSON.stringify(invalid.body));
  const updatedBundle = await api(`/api/admin/bundles/${bundle.id}`, { admin: true, method: 'PATCH', body: { items: [{ productId: product.id, quantity: 3, purchaseType: 'subscription', cadence: 'weekly' }] } });
  assert.equal(updatedBundle.status, 200, JSON.stringify(updatedBundle.body));
  assert.equal(updatedBundle.body.bundle.perDeliveryMinor, 99075);
  const removed = await api(`/api/admin/products/${product.id}`, { admin: true, method: 'DELETE' });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.archived, true);
  assert.equal((await api('/api/storefront')).body.bundles.some(item => item.id === bundle.id), false, 'Unavailable bundles must not silently lose products');
  assert.equal((await api(`/api/admin/bundles/${bundle.id}`, { admin: true, method: 'DELETE' })).status, 200);
  const deleted = await api(`/api/admin/products/${product.id}`, { admin: true, method: 'DELETE' });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.equal(deleted.body.deleted, true);
});

test('order filters search the full database, paginate and include complete Belgrade dates', async () => {
  const customerId = randomUUID();
  const prefix = `FILTER-${randomUUID()}`;
  await client.execute({ sql: 'INSERT INTO customers (id,email,full_name,phone,address_line_1,city,postal_code) VALUES (?,?,?,?,?,?,?)', args: [customerId, `${customerId}@example.test`, 'Filter Kupac', '+38161111222', 'Test 1', 'Beograd', '11000'] });
  // More than the previous 500-order limit; all fixtures live in the isolated test database.
  const timestamps = ['2026-10-24T21:59:59.999Z', '2026-10-24T22:00:00.000Z', '2026-10-25T22:59:59.999Z', '2026-10-25T23:00:00.000Z'];
  const args = [];
  const rows = Array.from({ length: 505 }, (_, index) => {
    const id = randomUUID();
    args.push(id, `${prefix}-${index}`, customerId, 'one_time', 'cash', index % 2 ? 'paid' : 'pending', 'planned', index < 4 ? '2026-11-01' : '2026-11-02', 10000 + index, 10000 + index, id, timestamps[index] ?? '2026-10-26 10:00:00');
    return '(?,?,?,?,?,?,?,?,?,?,?,?)';
  });
  await client.execute({ sql: `INSERT INTO orders (id,order_number,customer_id,kind,payment_method,payment_status,fulfillment_status,delivery_date,subtotal_minor,total_minor,idempotency_key,created_at) VALUES ${rows.join(',')}`, args });
  const list = async query => {
    const response = await api(`/api/admin/orders?q=${prefix}&${query}`, { admin: true });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  };
  const first = await list('sort=oldest');
  assert.equal(first.total, 505);
  assert.equal(first.orders.length, 50);
  const last = await list('sort=oldest&page=11');
  assert.equal(last.orders.length, 5);
  assert.ok(!first.orders.some(order => last.orders.some(other => order.id === other.id)));
  const localDay = await list('from=2026-10-25&to=2026-10-25');
  assert.deepEqual(localDay.orders.map(order => order.order_number).sort(), [`${prefix}-1`, `${prefix}-2`]);
  const combined = await list('dateField=delivery&from=2026-11-01&to=2026-11-01&paymentStatus=paid&paymentMethod=cash&fulfillmentStatus=planned&kind=one_time&sort=total_desc');
  assert.deepEqual(combined.orders.map(order => order.order_number), [`${prefix}-3`, `${prefix}-1`]);
  assert.equal((await list('date=2026-11-01')).total, 4);
  assert.equal((await list('from=2026-10-26')).total, 502);
  assert.equal((await list('to=2026-10-24')).total, 1);
  assert.equal((await list('kind=subscription_invoice')).total, 0);
  for (const query of ['from=2026-11-02&to=2026-11-01', 'from=2026-02-30', 'paymentStatus=invalid', 'page=0', 'sort=unknown']) {
    assert.equal((await api(`/api/admin/orders?${query}`, { admin: true })).status, 422, query);
  }
  assert.equal((await api('/api/admin/orders?q=%25', { admin: true })).body.total, 0, 'Search treats LIKE wildcards literally');
});


test('production CSP permits consented Google and Meta transports without broad script wildcards', async () => {
  const response = await fetch(origin + '/');
  const csp = response.headers.get('content-security-policy');
  assert.ok(csp);
  const directives = Object.fromEntries(csp.split(';').map(part => { const [name, ...values] = part.trim().split(/\s+/); return [name, values]; }));
  for (const vendor of ['https://www.googletagmanager.com', 'https://connect.facebook.net', 'https://www.googleadservices.com']) assert.ok(directives['script-src'].includes(vendor), vendor);
  for (const vendor of ['https://*.google-analytics.com', 'https://www.facebook.com', 'https://www.googleadservices.com']) assert.ok(directives['connect-src'].includes(vendor), vendor);
  assert.ok(!directives['script-src'].includes('*'));
  assert.ok(!directives['script-src'].includes("'unsafe-eval'"));
  assert.deepEqual(directives['frame-ancestors'], ["'none'"]);
});

test('localized pages ship translated HTML, canonical alternatives, schema and noindex for private pages', async () => {
  for (const [prefix, lang, title] of [['/en', 'en', 'Choose your milk | Mleko i Mleko'], ['/ru', 'ru', 'Выбери своё молоко | Млеко и Млеко'], ['/sr-latn', 'sr-Latn', 'Izaberi svoje mleko | Mleko i Mleko'], ['', 'sr-Cyrl', 'Изабери своје млеко | Млеко и Млеко']]) {
    const response = await fetch(origin + prefix + '/prodavnica');
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes(`<html lang="${lang}"`), html.match(/<html[^>]*>/)?.[0] + " URL=" + response.url);
    assert.ok(html.includes(`<title>${title}</title>`));
    const canonical = html.match(/rel="canonical" href="([^"]+)"/)[1];
    assert.equal(new URL(canonical).pathname, prefix + '/prodavnica');
    for (const tag of ['sr-Latn', 'sr-Cyrl', 'en', 'ru', 'x-default']) assert.ok(html.includes(`hrefLang="${tag}"`));
    const product = await (await fetch(origin + prefix + '/proizvodi/sveze-kravlje-mleko-1l')).text();
    const json = [...product.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
    assert.ok(JSON.stringify(json).includes(prefix + '/proizvodi/sveze-kravlje-mleko-1l'));
    const account = await (await fetch(origin + prefix + '/nalog')).text();
    assert.ok(account.includes('name="robots" content="noindex, nofollow"'));
    const admin = await fetch(origin + prefix + '/admin', { redirect: 'manual' });
    assert.equal(admin.status, prefix ? 308 : 200);
    if (prefix) assert.equal(new URL(admin.headers.get('location'), origin).pathname, '/admin');
  }
});

test('cash preparation, bulk payment and reviewed legacy import work on the persistent backend',async()=>{
  const product=(await api('/api/products')).body.products[0];
  const created=await api('/api/checkout',{method:'POST',headers:{'idempotency-key':randomUUID()},body:{items:[{productId:product.id,quantity:2,purchaseType:'subscription',cadence:'weekly'}],paymentMethod:'cash',customer:{email:'cash-first-runtime@example.test',fullName:'Test Prvi Paket',phone:'+381600000000',addressLine1:'Test 3',city:'Beograd',postalCode:'11000'}}});
  assert.equal(created.status,201,JSON.stringify(created.body));
  const order=(await client.execute({sql:'SELECT * FROM orders WHERE id=?',args:[created.body.order.id]})).rows[0];
  const preview=await api('/api/admin/delivery-preview?date='+order.delivery_date,{admin:true});assert.equal(preview.status,200,JSON.stringify(preview.body));
  const stop=preview.body.orders.find(row=>row.cash_orders?.some(cash=>cash.id===order.id));assert.ok(stop);assert.equal(stop.cash_due_minor,order.total_minor);
  const body={confirmed:true,orders:[{id:order.id,expectedUpdatedAt:order.updated_at}]},headers={'idempotency-key':randomUUID()};
  const paid=await api('/api/admin/orders/bulk-payment',{method:'POST',admin:true,headers,body});assert.equal(paid.status,200,JSON.stringify(paid.body));assert.equal(paid.body.succeeded,1);
  const replay=await api('/api/admin/orders/bulk-payment',{method:'POST',admin:true,headers,body});assert.deepEqual(replay.body,paid.body);
  const db={first:async(sql,...args)=>(await client.execute({sql,args})).rows[0],batch:async statements=>{
    if(!pgClient)return client.batch(statements.map(s=>({sql:s.sql,args:s.bindings??[]})),'write');
    await pgClient.query('BEGIN');try{for(const s of statements)await pgClient.query(postgresSql(s.sql),s.bindings??[]);await pgClient.query('COMMIT');}catch(error){await pgClient.query('ROLLBACK');throw error;}
  }};
  const row={external_customer_id:'old-runtime-1',full_name:'Test Stari Paket',email:'legacy-runtime@example.test',phone:'+381600000001',address:'Test 4',city:'Beograd',postal_code:'11000',external_order_id:'old-runtime-package',next_delivery_date:order.delivery_date,paid:'true',payment_method:'cash',advance_provider:'fiscomm',advance_mode:'live',advance_invoice_number:'TEST-LEGACY-RUNTIME',advance_time:'2020-01-01T10:00:00Z',purchased_at:'2020-01-01T10:00:00Z',total_rsd:'3400',delivery_fee_rsd:'1400',remaining_rsd:'1700',delivery_tax_label:'A',product_id:product.id,cadence:'weekly',quantity:'2',delivered_quantity:'4',unit_price_rsd:'250',net_product_rsd:'2000',allocated_delivery_rsd:'1400',tax_label:'A'};
  const before=await db.first('SELECT COUNT(*) n FROM outbox');
  const plan=await prepareCustomerImport([row],{db,batchId:'runtime-legacy',validatePackage:async()=>{}});assert.deepEqual(plan.errors,[]);assert.equal(plan.remainingMinor,170000);
  await applyCustomerImport(plan,{db,approvedHash:plan.approvalHash});assert.equal((await db.first('SELECT COUNT(*) n FROM outbox')).n,before.n);
  const repeated=await prepareCustomerImport([row],{db,batchId:'runtime-legacy',validatePackage:async()=>{}});assert.equal(repeated.alreadyImported,true);
  const balance=await db.first('SELECT imported_delivered_quantity n FROM package_lines WHERE order_item_id=?',plan.statements.find(s=>s.sql.startsWith('INSERT INTO order_items')).bindings[0]);assert.equal(balance.n,4);
});
