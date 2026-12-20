// Where FURST keeps state between function runs: devices, Telegram chats, the
// one-time link tokens, rate limits, locks and "already sent" markers.
// Upstash Redis over its REST API with plain fetch (ported from sg-psi).
//
// Privacy: the browser's random device id is its private key, so it is never
// stored. Everything is filed under deviceKey(deviceId), a sha256 hash of it.
// The hash cannot be turned back into the id, and a route can only reach the
// record whose id the caller knows. Rate limit counters are filed under a hash
// of the IP address for the same reason.
//
// Connected from the Vercel Marketplace, Upstash sets KV_REST_API_URL and
// KV_REST_API_TOKEN; set up on Upstash directly, it is UPSTASH_REDIS_REST_URL
// and UPSTASH_REDIS_REST_TOKEN. Either pair works. Read at call time, not at
// import, so tests can set them.

import { createHash } from 'node:crypto';
import { randomToken } from './crypto.js';

const PREFIX = 'gftvfurst';
const DEVICES = `${PREFIX}:devices`;
const CHATS = `${PREFIX}:tg:chats`;
const LINK_TTL_SECONDS = 600;
const DEFAULT_SENT_SECONDS = 864000;
const RATE_WINDOW_SECONDS = 60;
const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

function endpoint() {
  if (process.env.KV_REST_API_URL) {
    return process.env.KV_REST_API_URL;
  }
  if (process.env.UPSTASH_REDIS_REST_URL) {
    return process.env.UPSTASH_REDIS_REST_URL;
  }
  return '';
}

function accessToken() {
  if (process.env.KV_REST_API_TOKEN) {
    return process.env.KV_REST_API_TOKEN;
  }
  if (process.env.UPSTASH_REDIS_REST_TOKEN) {
    return process.env.UPSTASH_REDIS_REST_TOKEN;
  }
  return '';
}

// True when the Redis REST address and token are both set.
export function keyValueStoreConfigured() {
  return Boolean(endpoint() && accessToken());
}

// The key a device is stored under: sha256 (hex) of the raw device id. Only
// this hash ever reaches the store, a link token or a log line.
export function deviceKey(deviceId) {
  return createHash('sha256').update(String(deviceId)).digest('hex');
}

// Runs one Redis command and returns its result. Errors name the command, never
// the key or value, so nothing private ends up in a log.
export async function redis(...command) {
  const response = await fetch(endpoint(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command.map(String)),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  let hasError = false;
  if (data && data.error) {
    hasError = true;
  }
  if (!response.ok || hasError) {
    let reason = response.status;
    if (hasError) {
      reason = data.error;
    }
    throw new Error(`redis ${command[0]} failed: ${reason}`);
  }
  if (data === null || data === undefined) {
    return null;
  }
  return data.result;
}

function parseStored(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return JSON.parse(value);
}

// HGETALL answers with a flat [field, value, field, value, ...].
function toPairs(flatList) {
  const pairs = [];
  let list = [];
  if (flatList) {
    list = flatList;
  }
  for (let index = 0; index < list.length; index += 2) {
    pairs.push([list[index], parseStored(list[index + 1])]);
  }
  return pairs;
}

// A hash of JSON records. `key` below is the field: the device hash, or the
// Telegram chat id.
function hashStore(hashName) {
  return {
    async has(key) {
      return (await redis('HEXISTS', hashName, key)) === 1;
    },
    async get(key) {
      return parseStored(await redis('HGET', hashName, key));
    },
    async set(key, value) {
      await redis('HSET', hashName, key, JSON.stringify(value));
    },
    async delete(key) {
      await redis('HDEL', hashName, key);
    },
    async size() {
      return Number(await redis('HLEN', hashName));
    },
    // Every entry as [key, value] pairs. Only the daily notification run
    // calls this; no route does.
    async all() {
      return toPairs(await redis('HGETALL', hashName));
    },
  };
}

// Device: { subscription, prefs, locale, telegram, updatedAt }, by deviceKey().
export const devices = hashStore(DEVICES);

// Chat: { prefs, locale, device, kind, updatedAt }, by Telegram chat id.
// `device` is a deviceKey() or null. No names or usernames are kept.
export const chats = hashStore(CHATS);

// One-time tokens that tie a Telegram /start to a device on the site. The
// value is the device KEY (the hash), not the raw id.
export const linkTokens = {
  async create(deviceHash) {
    const token = randomToken(24);
    await redis('SET', `${PREFIX}:tg:link:${token}`, deviceHash, 'EX', LINK_TTL_SECONDS);
    return token;
  },
  // Single use: GETDEL reads and removes in one step. Returns the device key.
  async take(token) {
    if (typeof token !== 'string' || !LINK_TOKEN_PATTERN.test(token)) {
      return null;
    }
    const deviceHash = await redis('GETDEL', `${PREFIX}:tg:link:${token}`);
    if (!deviceHash) {
      return null;
    }
    return deviceHash;
  },
};

// Requests per IP per minute. True when over the limit. The counter is filed
// under a hash of the address, so no IP is stored.
export async function rateLimited(ipAddress, limit) {
  const counterKey = `${PREFIX}:rate:${deviceKey(ipAddress).slice(0, 32)}`;
  // The expiry is set atomically with the counter's creation, so a failure
  // between two calls can never leave a counter that lives forever.
  await redis('SET', counterKey, '0', 'EX', RATE_WINDOW_SECONDS, 'NX');
  const count = Number(await redis('INCR', counterKey));
  return count > limit;
}

// A lock, so a slow cron run and the next one cannot both send.
export async function takeLock(name, seconds) {
  return (await redis('SET', `${PREFIX}:lock:${name}`, '1', 'NX', 'EX', seconds)) === 'OK';
}

// Frees a named lock early so the next run does not have to wait for it to expire.
export async function releaseLock(name) {
  await redis('DEL', `${PREFIX}:lock:${name}`);
}

// Forgets a markSent claim, so a send that failed can be tried again.
export async function unmarkSent(key) {
  await redis('DEL', `${PREFIX}:sent:${key}`);
}

// Marks a reminder or change as sent to one recipient. True when it was not
// marked before (so the caller should send), false when it already was.
export async function markSent(key, seconds = DEFAULT_SENT_SECONDS) {
  return (await redis('SET', `${PREFIX}:sent:${key}`, '1', 'NX', 'EX', seconds)) === 'OK';
}
