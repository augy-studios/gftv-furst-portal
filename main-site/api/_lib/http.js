// Request and response helpers shared by every route (ported from OneLink).
//
// Errors go out as a short machine code ({ ok: false, error: "rate_limited" })
// rather than English, so the browser can look the sentence up in its own
// locale file. There are no cookies here, so cross-site requests are refused by
// an Origin check on every state-changing method, plus a JSON content type on
// requests that carry a body (a plain HTML form cannot send one).

import { allowedOrigins } from './env.js';

const MAX_BODY_BYTES = 32 * 1024;

// Writes a JSON body with the given status code.
export function send(response, status, body) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  // no-store unless the route chose its own caching (the public con list).
  if (!response.getHeader('Cache-Control')) {
    response.setHeader('Cache-Control', 'no-store');
  }
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(JSON.stringify(body));
}

// Answers 200 with { ok: true } plus any extra data.
export function ok(response, data = {}) {
  send(response, 200, { ok: true, ...data });
}

// Answers an error with a short machine readable code, never internals.
export function fail(response, status, error, extra = {}) {
  send(response, status, { ok: false, error, ...extra });
}

// Answers an error with a short machine readable code, never internals.
// Answers a generic 500 and logs the real cause server side only.
export function failInternal(response, cause, where) {
  let detail = cause;
  if (cause !== null && cause !== undefined && cause.message !== null && cause.message !== undefined) {
    detail = cause.message;
  }
  console.error(`[furst] ${where}:`, detail);
  if (!response.headersSent) {
    // A failure answer must never be cached by the CDN.
    response.setHeader('Cache-Control', 'no-store');
    fail(response, 500, 'server_error');
  }
}

// Wraps a route so anything thrown becomes a plain 500 with no detail sent.
export function route(name, handler) {
  return async (request, response) => {
    try {
      await handler(request, response);
    } catch (cause) {
      failInternal(response, cause, name);
    }
  };
}

// Method, origin and content type, in one call at the top of a route.
// Returns true when the request has been answered and the route should stop.
// DELETE carries no body, so it needs the Origin check but not a content type.
// The same goes for a POST with an empty body (the Telegram link button and the
// test button send none): the browser sets no content type for those.
export function guard(request, response, methods) {
  if (!methods.includes(request.method)) {
    response.setHeader('Allow', methods.join(', '));
    fail(response, 405, 'method_not_allowed');
    return true;
  }
  if (request.method === 'GET' || request.method === 'HEAD') {
    return false;
  }

  const origin = request.headers.origin;
  if (!allowedOrigins().includes(origin) && !isLocalDev(origin)) {
    fail(response, 403, 'bad_origin');
    return true;
  }
  if (request.method === 'DELETE') {
    return false;
  }
  if (hasNoBody(request)) {
    return false;
  }
  let contentType = request.headers['content-type'];
  if (!contentType) {
    contentType = '';
  }
  if (!String(contentType).toLowerCase().startsWith('application/json')) {
    fail(response, 415, 'bad_content_type');
    return true;
  }
  return false;
}

// True when the request carries no body: Content-Length is 0, or there is no
// Content-Length and no chunked Transfer-Encoding either.
function hasNoBody(request) {
  const contentLength = request.headers['content-length'];
  const transferEncoding = request.headers['transfer-encoding'];
  if (contentLength === '0') {
    return true;
  }
  if (contentLength === undefined && transferEncoding === undefined) {
    return true;
  }
  return false;
}

// `vercel dev` on localhost, where SITE_URL is still the production origin.
function isLocalDev(origin) {
  if (process.env.VERCEL_ENV === 'production') {
    return false;
  }
  if (typeof origin === 'string' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return true;
  }
  return false;
}

// The parsed JSON body, or null after answering 400. Vercel's Node runtime
// parses JSON bodies itself; the stream fallback covers anything that does not.
export async function readJson(request, response, { maxBytes = MAX_BODY_BYTES } = {}) {
  try {
    let body = request.body;
    if (body === undefined) {
      body = await readStream(request, maxBytes);
    }
    if (typeof body === 'string') {
      if (body === '') {
        body = {};
      } else {
        body = JSON.parse(body);
      }
    }
    if (Buffer.isBuffer(body)) {
      body = JSON.parse(body.toString('utf8'));
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('not an object');
    }
    return body;
  } catch {
    fail(response, 400, 'bad_request');
    return null;
  }
}

// The raw body as text, refused once it passes maxBytes.
function readStream(request, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

// Reads one query parameter as text, or an empty text when absent.
export function query(request, name) {
  let value;
  if (request.query !== null && request.query !== undefined) {
    value = request.query[name];
  }
  if (value === null || value === undefined) {
    value = new URL(request.url, 'http://x').searchParams.get(name);
  }
  if (typeof value === 'string') {
    return value;
  }
  return '';
}

// The caller's address: the first X-Forwarded-For entry, else X-Real-IP,
// else the socket's own address, else 'unknown'.
export function clientIp(request) {
  let forwardedHeader = request.headers['x-forwarded-for'];
  if (!forwardedHeader) {
    forwardedHeader = '';
  }
  const forwarded = String(forwardedHeader).split(',')[0].trim();
  if (forwarded) {
    return forwarded;
  }
  let realIpHeader = request.headers['x-real-ip'];
  if (!realIpHeader) {
    realIpHeader = '';
  }
  const realIp = String(realIpHeader);
  if (realIp) {
    return realIp;
  }
  if (request.socket !== null && request.socket !== undefined && request.socket.remoteAddress) {
    return request.socket.remoteAddress;
  }
  return 'unknown';
}
