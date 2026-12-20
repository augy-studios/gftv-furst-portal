// Web Push from the server (ported from sg-psi's notify.js). VAPID keys come
// from the environment; subscriptions live on the device record in KV.

import webpush from 'web-push';
import { devices, keyValueStoreConfigured } from './kv.js';

const DEFAULT_TIME_TO_LIVE_SECONDS = 24 * 3600;
const GONE_STATUS_CODES = [404, 410];

// True when all three VAPID settings are present, so the server may sign pushes.
export function vapidConfigured() {
  const hasPublicKey = Boolean(process.env.VAPID_PUBLIC_KEY);
  const hasPrivateKey = Boolean(process.env.VAPID_PRIVATE_KEY);
  const hasSubject = Boolean(process.env.VAPID_SUBJECT);
  if (!hasPublicKey || !hasPrivateKey) {
    return false;
  }
  return hasSubject;
}

// True when pushes can be both signed and stored against a device.
export function pushConfigured() {
  if (!keyValueStoreConfigured()) {
    return false;
  }
  return vapidConfigured();
}

// The public VAPID key the browser needs to subscribe, or null when unset.
export function publicKey() {
  if (process.env.VAPID_PUBLIC_KEY) {
    return process.env.VAPID_PUBLIC_KEY;
  }
  return null;
}

// Sends one payload ({ title, body, url, tag, icon }) to a device's browser.
// Returns 'sent', 'dropped' (the subscription is gone for good, and has been
// removed from the device) or 'failed'.
//
// `deviceKey` is the device's HASHED key (see kv.js deviceKey), the same one it
// is stored under. It is only used to clear a dead subscription, and is never
// logged. Without it a dead subscription cannot be cleared.
export async function sendPush(device, payload, { timeToLive = DEFAULT_TIME_TO_LIVE_SECONDS, urgency = 'normal', deviceKey = null } = {}) {
  if (!device || !device.subscription || !vapidConfigured()) {
    return 'failed';
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  try {
    await webpush.sendNotification(device.subscription, JSON.stringify(payload), { TTL: timeToLive, urgency });
    return 'sent';
  } catch (error) {
    // 404 and 410 mean the subscription is gone for good: permission revoked,
    // or site data cleared.
    if (GONE_STATUS_CODES.includes(error.statusCode)) {
      if (deviceKey) {
        await dropSubscription(deviceKey).catch(() => {});
      }
      return 'dropped';
    }
    // Only the status code is logged: the error body can echo the push
    // service's endpoint, which identifies the browser.
    console.error('[furst] push failed, status', error.statusCode);
    return 'failed';
  }
}

// Only the subscription goes: the device keeps its prefs and Telegram link.
async function dropSubscription(deviceKey) {
  const device = await devices.get(deviceKey);
  if (!device) {
    return;
  }
  device.subscription = null;
  device.updatedAt = new Date().toISOString();
  await devices.set(deviceKey, device);
}
