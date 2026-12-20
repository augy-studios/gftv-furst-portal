// Where FURST keeps state between function runs: devices, Telegram chats, the
// one-time link tokens, rate limits, locks and "already sent" markers.
// Upstash Redis over its REST API with plain fetch (ported from sg-psi).
//
// Connected from the Vercel Marketplace, Upstash sets KV_REST_API_URL and
// KV_REST_API_TOKEN; set up on Upstash directly, it is UPSTASH_REDIS_REST_URL
// and UPSTASH_REDIS_REST_TOKEN. Either pair works. Read at call time, not at
// import, so tests can set them.

import { randomToken } from './crypto.js';

const PREFIX = 'gftvfurst';
const DEVICES = `${PREFIX}:devices`;
const CHATS = `${PREFIX}:tg:chats`;
const LINK_TTL_SECONDS = 600;
const DEFAULT_SENT_SECONDS = 864000;

function endpoint() {
  return process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
}

function token() {
  return process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
}

export function kvConfigured() {
  return Boolean(endpoint() && token());
}

export async function redis(...command) {
  const response = await fetch(endpoint(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command.map(String)),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || (data && data.error)) {
    const reason = data && data.error ? data.error : response.status;
    throw new Error(`redis ${command[0]} failed: ${reason}`);
  }
  return data ? data.result : null;
}

function parse(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return JSON.parse(value);
}

// HGETALL answers with a flat [field, value, field, value, ...].
function pairs(flat) {
  const out = [];
  const list = flat || [];
  for (let index = 0; index < list.length; index += 2) {
    out.push([list[index], parse(list[index + 1])]);
  }
  return out;
}

function hashStore(key) {
  return {
    async has(id) {
      return (await redis('HEXISTS', key, id)) === 1;
    },
    async get(id) {
      return parse(await redis('HGET', key, id));
    },
    async set(id, value) {
      await redis('HSET', key, id, JSON.stringify(value));
    },
    async delete(id) {
      await redis('HDEL', key, id);
    },
    async size() {
      return Number(await redis('HLEN', key)) || 0;
    },
    // Every entry, as [id, value] pairs.
    async all() {
      return pairs(await redis('HGETALL', key));
    },
  };
}

// Device: { subscription, prefs, locale, telegram, updatedAt } by device id.
export const devices = hashStore(DEVICES);

// Chat: { prefs, locale, device, kind, name, updatedAt } by Telegram chat id.
// A chat store has no size/has needs in the contract, but they are harmless.
export const chats = hashStore(CHATS);

// One-time tokens that tie a Telegram /start to a device on the site.
export const linkTokens = {
  async create(deviceId) {
    const value = randomToken(24);
    await redis('SET', `${PREFIX}:tg:link:${value}`, deviceId, 'EX', LINK_TTL_SECONDS);
    return value;
  },
  // Single use: GETDEL reads and removes in one step.
  async take(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(value)) {
      return null;
    }
    const deviceId = await redis('GETDEL', `${PREFIX}:tg:link:${value}`);
    return deviceId || null;
  },
};

// Requests per IP per minute. True when over the limit.
export async function rateLimited(ip, limit) {
  const key = `${PREFIX}:rate:${ip}`;
  const count = Number(await redis('INCR', key));
  if (count === 1) {
    await redis('EXPIRE', key, 60);
  }
  return count > limit;
}

// A lock, so a slow cron run and the next one cannot both send.
export async function takeLock(name, seconds) {
  return (await redis('SET', `${PREFIX}:lock:${name}`, '1', 'NX', 'EX', seconds)) === 'OK';
}

export async function releaseLock(name) {
  await redis('DEL', `${PREFIX}:lock:${name}`);
}

// Marks a reminder or change as sent to one recipient. True when it was not
// marked before (so the caller should send), false when it already was.
export async function markSent(key, seconds = DEFAULT_SENT_SECONDS) {
  return (await redis('SET', `${PREFIX}:sent:${key}`, '1', 'NX', 'EX', seconds)) === 'OK';
}
