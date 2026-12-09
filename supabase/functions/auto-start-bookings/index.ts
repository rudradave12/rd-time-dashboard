import { createClient } from 'npm:@supabase/supabase-js@2';

function env(name: string): string {
  return (Deno.env.get(name) || '').trim();
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function isAuthorizedJob(request: Request): boolean {
  const expected = env('EDGE_JOB_SECRET');
  if (!expected) return false;
  const provided = request.headers.get('x-rd-job-secret') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  return provided === expected;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (!isAuthorizedJob(request)) return json({ error: 'Unauthorized scheduler request.' }, 401);

  const supabaseUrl = env('SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY');
  if (!supabaseUrl || !serviceKey) return json({ error: 'Supabase service configuration is missing.' }, 503);

  const database = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const result = await database.rpc('rd_auto_start_due_bookings');
  if (result.error) return json({ error: result.error.message }, 500);
  return json({ ok: true, result: result.data });
});
