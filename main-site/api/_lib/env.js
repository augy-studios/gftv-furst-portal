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

// The public origin, with no trailing slash. Every state-changing request must
// come from it (http.js guard), and links in notifications are built on it.
export function siteUrl() {
  return optionalEnv('SITE_URL', 'https://furst.globalfurry.tv').replace(/\/+$/, '');
}

// The public origin of the site, used to build absolute links.
export function siteOrigin() {
  return new URL(siteUrl()).origin;
}
