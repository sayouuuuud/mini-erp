import { handleBulkepin } from '../_shared/bulkepin.ts';

Deno.serve((request) => handleBulkepin(request, {
  apiKey: Deno.env.get('BULKEPIN_API_KEY') || '',
  supabaseUrl: Deno.env.get('SUPABASE_URL') || '',
  supabaseAnonKey: Deno.env.get('SUPABASE_ANON_KEY') || '',
}));
