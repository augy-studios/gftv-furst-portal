// Tokens and constant-time comparison. The Telegram link token and the cron
// secret check are the only places this app needs either.

import { randomBytes, timingSafeEqual } from 'node:crypto';

// A random URL-safe token; used for link tokens that must be unguessable.
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

// Constant-time comparison of two strings. Values of different lengths are
// unequal at once; timingSafeEqual needs the lengths to match.
export function safeEqual(left, right) {
  const leftBytes = Buffer.from(String(left), 'utf8');
  const rightBytes = Buffer.from(String(right), 'utf8');
  if (leftBytes.length !== rightBytes.length) {
    return false;
  }
  return timingSafeEqual(leftBytes, rightBytes);
}
