const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const secret = 'test-secret-not-real';
const source = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'worker.js'), 'utf8');
// The worker is an ES module inside a CommonJS package, so load it through a data URL.
const load = () => import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const b64url = value => Buffer.from(value).toString('base64url');
const sign = (payload, key = secret) => {
  const body = b64url(JSON.stringify(payload));
  return b64url(crypto.createHmac('sha256', key).update(body).digest()) + '.' + body;
};
const env = { THREADS_APP_SECRET: secret, ASSETS: { fetch: async request => new Response('static:' + new URL(request.url).pathname, { status: 200 }) } };
const post = (route, body, type = 'application/x-www-form-urlencoded') => new Request('https://nexcel.kz' + route, { method: 'POST', headers: { 'content-type': type }, body });
const form = signedRequest => new URLSearchParams({ signed_request: signedRequest }).toString();

test('callback page is plain, noindex and never touches the code parameter', async () => {
  const { default: worker } = await load();
  const logs = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...args) => logs.push(args.join(' '));
  try {
    const response = await worker.fetch(new Request('https://nexcel.kz/threads/callback?code=SECRETCODE123'), env);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    assert.match(response.headers.get('x-robots-tag'), /noindex/);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const html = await response.text();
    assert.match(html, /Авторизация завершена/);
    assert.match(html, /<meta name="robots" content="noindex/);
    assert.ok(!html.includes('SECRETCODE123'));
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(logs, []);
  assert.equal((await worker.fetch(new Request('https://nexcel.kz/threads/callback', { method: 'POST' }), env)).status, 405);
});

test('uninstall accepts a valid signature and rejects everything else with 400', async () => {
  const { default: worker } = await load();
  const good = await worker.fetch(post('/threads/uninstall', form(sign({ algorithm: 'HMAC-SHA256', user_id: '1' }))), env);
  assert.equal(good.status, 200);
  for (const body of [form(sign({ algorithm: 'HMAC-SHA256', user_id: '1' }, 'other-secret')), form('not-a-signed-request'), form(''), '', 'signed_request=a.b']) {
    assert.equal((await worker.fetch(post('/threads/uninstall', body), env)).status, 400, body);
  }
  const tampered = sign({ algorithm: 'HMAC-SHA256', user_id: '1' }).split('.');
  tampered[1] = b64url(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: '2' }));
  assert.equal((await worker.fetch(post('/threads/uninstall', form(tampered.join('.'))), env)).status, 400);
  assert.equal((await worker.fetch(post('/threads/uninstall', form(sign({ algorithm: 'MD5' }))), { ...env, THREADS_APP_SECRET: undefined })).status, 400, 'missing secret');
  assert.equal((await worker.fetch(post('/threads/uninstall', form(sign({ algorithm: 'MD5' }))), env)).status, 400, 'wrong algorithm');
  assert.equal((await worker.fetch(new Request('https://nexcel.kz/threads/uninstall'), env)).status, 405);
});

test('delete returns the deletion page URL and a fresh confirmation code', async () => {
  const { default: worker } = await load();
  const request = () => post('/threads/delete', form(sign({ algorithm: 'HMAC-SHA256', user_id: '42' })));
  const first = await worker.fetch(request(), env);
  const second = await worker.fetch(request(), env);
  assert.equal(first.status, 200);
  assert.match(first.headers.get('content-type'), /^application\/json/);
  const a = await first.json();
  const b = await second.json();
  assert.equal(a.url, 'https://nexcel.kz/data-deletion');
  assert.deepEqual(Object.keys(a).sort(), ['confirmation_code', 'url']);
  assert.match(a.confirmation_code, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.confirmation_code, b.confirmation_code);
  assert.ok(!JSON.stringify(a).includes('42'));
  assert.equal((await worker.fetch(post('/threads/delete', form('x.y')), env)).status, 400);
});

test('other requests go to static assets and the secret is not in the repository', async () => {
  const { default: worker } = await load();
  const response = await worker.fetch(new Request('https://nexcel.kz/threads/unknown'), env);
  assert.equal(await response.text(), 'static:/threads/unknown');
  assert.ok(!source.includes(secret));
  const config = fs.readFileSync(path.resolve(__dirname, '..', 'wrangler.jsonc'), 'utf8');
  assert.doesNotMatch(config, /THREADS_APP_SECRET/);
  assert.match(config, /"run_worker_first": \["\/threads\/\*"\]/);
});
