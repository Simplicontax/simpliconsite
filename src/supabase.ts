import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabasePublishableKey!, {
      global: {
        fetch: (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url === `${supabaseUrl!.replace(/\/$/, '')}/rest/v1/rpc/save_tax_filing_answers`) {
            return fetch(input, { ...init, keepalive: true });
          }
          return fetch(input, init);
        },
      },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;
