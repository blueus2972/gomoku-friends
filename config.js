// Public Supabase configuration (publishable key protected by RLS)
const overrides = typeof globalThis !== 'undefined' && globalThis.__GOMOKU_CONFIG__ ? globalThis.__GOMOKU_CONFIG__ : {};

export const SUPABASE_URL = overrides.supabaseUrl || 'https://drkgdvlgoiyfdaeustqc.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY =
  overrides.supabasePublishableKey || 'sb_publishable_l6VloyN3yMwjfxstsUg0tw_Qg2QpT4U';
export const SUPABASE_SDK_URL =
  overrides.supabaseSdkUrl || 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.50.0/+esm';
