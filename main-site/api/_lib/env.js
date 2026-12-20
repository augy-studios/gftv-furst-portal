// Environment access in one place, so a missing variable fails with its name
// rather than as an undefined somewhere downstream. See .env.example.

// Reads a setting that must exist; throws a clear error naming it when missing.
export function requiredEnv(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`missing environment variable ${name}`);
  }
  return value.trim();
}

// Reads a setting that may be missing; gives back the fallback instead.
export function optionalEnv(name, fallback = '') {
  const value = process.env[name];
  if (typeof value === 'string' && value.trim() !== '') {
    return value.trim();
  }
  return fallback;
}

// The public address the site is served from, with no trailing slash. Links in
// notifications and Telegram messages are built on it, and the setup script
// points the Telegram webhook at it. Set SITE_URL to the staging address while
// the site lives there.
export function siteUrl() {
  return optionalEnv('SITE_URL', 'https://furst.globalfurry.tv').replace(/\/+$/, '');
}

// The public origin of the site, used to build absolute links.
export function siteOrigin() {
  return new URL(siteUrl()).origin;
}

// The addresses FURST is served from. Requests that change something are
// accepted from any of these, so the site works on both while it moves from
// staging to its final address.
const KNOWN_ORIGINS = ['https://furst.globalfurry.tv', 'https://staging.furst.globalfurry.tv'];

// Every origin a state-changing request may come from: the known addresses
// above, plus SITE_URL's origin in case it is set to yet another address.
export function allowedOrigins() {
  const origins = [...KNOWN_ORIGINS];
  const configuredOrigin = siteOrigin();
  if (!origins.includes(configuredOrigin)) {
    origins.push(configuredOrigin);
  }
  return origins;
}
