// Service role client. Server only: the key bypasses RLS, which is enabled on
// every gftvfurst_ table with no policies, so nothing else can read them.
// The gftvonelink_ tables belong to OneLink and are only ever read here.

import { createClient } from '@supabase/supabase-js';
import { requiredEnv } from './env.js';

let client = null;

// Tests run every query against an in-memory stand-in.
export function useTestClient(fake) {
  client = fake;
}

// The shared Supabase client, created on first use.
export function database() {
  if (!client) {
    client = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

// Table names, written once.
export const TABLES = Object.freeze({
  furcons: 'gftvonelink_furcons',
  onelinkSettings: 'gftvonelink_settings',
  conState: 'gftvfurst_con_state',
  changes: 'gftvfurst_changes',
  settings: 'gftvfurst_settings',
});
