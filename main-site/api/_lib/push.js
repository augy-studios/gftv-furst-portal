// Web Push from the server (ported from sg-psi's notify.js). VAPID keys come
// from the environment; subscriptions live on the device record in KV.

import webpush from 'web-push';
import { devices, kvConfigured } from './kv.js';

const DEFAULT_TTL = 24 * 3600;

export function vapidConfigured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
}

export function pushConfigured() {
  return kvConfigured() && vapidConfigured();
}

export function publicKey() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

// Sends one payload ({ title, body, url, tag, icon }) to a device's browser.
// Returns 'sent', 'dropped' (the subscription is gone for good, and has been
// removed from the device) or 'failed'. Pass { deviceId } so a dead
// subscription can be cleared; device.id is used when it has one.
export async function sendPush(device, payload, { ttl = DEFAULT_TTL, urgency = 'normal', deviceId = null } = {}) {
  if (!device || !device.subscription || !vapidConfigured()) {
    return 'failed';
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  try {
    await webpush.sendNotification(device.subscription, JSON.stringify(payload), { TTL: ttl, urgency });
    return 'sent';
  } catch (error) {
    // 404 and 410 mean the subscription is gone for good: permission revoked,
    // or site data cleared.
    if (error.statusCode === 404 || error.statusCode === 410) {
      const id = deviceId || device.id;
      if (id) {
        await dropSubscription(id).catch(() => {});
      }
      return 'dropped';
    }
    console.error('[furst] push failed:', error.statusCode || '', error.body || error.message);
    return 'failed';
  }
}

// Only the subscription goes: the device keeps its prefs and Telegram link.
async function dropSubscription(id) {
  const device = await devices.get(id);
  if (!device) {
    return;
  }
  device.subscription = null;
  device.updatedAt = new Date().toISOString();
  await devices.set(id, device);
}
