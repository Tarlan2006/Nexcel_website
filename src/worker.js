// Cloudflare Worker for the Threads app endpoints. It runs first only for /threads/*
// (see run_worker_first in wrangler.jsonc); everything else is served by static assets.
// THREADS_APP_SECRET is a Cloudflare secret and is never stored in the repository.

const DELETION_URL = 'https://nexcel.kz/data-deletion';
const MAX_BODY_BYTES = 8192;

// Worker responses do not pass through _headers, so the security headers are set here.
// no-referrer keeps the OAuth "code" in the callback URL from leaking to other sites.
const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000'
};

const CALLBACK_PAGE = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex, nofollow" />
<title>Авторизация завершена | Nexcel Solutions</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fbfbfa;color:#141619;font:16px/1.5 system-ui,sans-serif}main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0;color:#5a5e67}</style>
</head>
<body>
<main>
<h1>Авторизация завершена</h1>
<p>Окно можно закрыть.</p>
</main>
</body>
</html>
`;

function respond(body, status, extra = {}) {
  return new Response(body, { status, headers: { ...BASE_HEADERS, ...extra } });
}

function json(data, status = 200) {
  return respond(JSON.stringify(data), status, { 'Content-Type': 'application/json; charset=utf-8' });
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

// signed_request = base64url(HMAC-SHA256(payload, secret)) + "." + base64url(JSON payload).
// Returns the parsed payload when the signature is valid and null for anything else.
export async function parseSignedRequest(signedRequest, secret) {
  if (typeof signedRequest !== 'string' || !secret) return null;
  const parts = signedRequest.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    // subtle.verify compares in constant time.
    const valid = await crypto.subtle.verify('HMAC', key, base64UrlToBytes(parts[0]), new TextEncoder().encode(parts[1]));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
    if (!payload || typeof payload !== 'object') return null;
    if (payload.algorithm && String(payload.algorithm).toUpperCase() !== 'HMAC-SHA256') return null;
    return payload;
  } catch {
    return null;
  }
}

async function readSignedRequest(request, env) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_BODY_BYTES) return null;
  let text;
  try {
    text = await request.text();
  } catch {
    return null;
  }
  if (text.length > MAX_BODY_BYTES) return null;
  const signedRequest = new URLSearchParams(text).get('signed_request');
  return parseSignedRequest(signedRequest, env.THREADS_APP_SECRET);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

    if (path === '/threads/callback') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return respond('Method Not Allowed', 405, { Allow: 'GET, HEAD' });
      // The "code" query parameter is intentionally never read, logged or forwarded.
      return respond(request.method === 'HEAD' ? null : CALLBACK_PAGE, 200, { 'Content-Type': 'text/html; charset=utf-8' });
    }

    if (path === '/threads/uninstall' || path === '/threads/delete') {
      if (request.method !== 'POST') return respond('Method Not Allowed', 405, { Allow: 'POST' });
      const payload = await readSignedRequest(request, env);
      if (!payload) return json({ error: 'invalid_signed_request' }, 400);
      if (path === '/threads/uninstall') return respond(null, 200);
      return json({ url: DELETION_URL, confirmation_code: crypto.randomUUID() });
    }

    return env.ASSETS.fetch(request);
  }
};
