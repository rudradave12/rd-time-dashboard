import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getFirebaseIdToken } from './firebase.ts';

/**
 * Accept either the normal project root URL or a legacy REST endpoint copied
 * from Supabase's API settings.  The SDK always needs the project root.
 */
export function normalizeSupabaseUrl(value: string): string {
  return value
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

const rawUrl = String(import.meta.env.VITE_SUPABASE_URL || '');
const supabaseUrl = normalizeSupabaseUrl(rawUrl);
const supabasePublishableKey = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error('Supabase browser configuration is missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
}

/**
 * Firebase owns the browser sign-in state. Supabase receives the current
 * Firebase ID token for RLS and RPC authorization; it does not create a
 * second Supabase Auth session in this browser.
 */
export const supabase: SupabaseClient = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
  accessToken: async () => (await getFirebaseIdToken()) || null,
});

export function isSupabaseConfigured(): boolean {
  return Boolean(supabaseUrl && supabasePublishableKey);
}
