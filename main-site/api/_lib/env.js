// Environment access in one place, so a missing variable fails with its name
// rather than as an undefined somewhere downstream. See .env.example.

export function requiredEnv(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`missing environment variable ${name}`);
  }
  return value.trim();
}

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

export function siteOrigin() {
  return new URL(siteUrl()).origin;
}
