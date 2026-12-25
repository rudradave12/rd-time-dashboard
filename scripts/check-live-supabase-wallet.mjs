import fs from 'node:fs';
import path from 'node:path';

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const result = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

const env = loadDotEnv(path.resolve(process.cwd(), '.env'));
const supabaseUrl = env.VITE_SUPABASE_URL;
const anonKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !anonKey) {
  console.log('LIVE_SUPABASE_CHECK: Missing VITE_SUPABASE_URL or publishable key in .env');
  process.exit(0);
}

const headers = {
  apikey: anonKey,
  Authorization: `Bearer ${anonKey}`,
  'Content-Type': 'application/json',
};

async function probeRest(table) {
  const res = await fetch(`${supabaseUrl}/rest/v1/${table}?select=*&limit=1`, { headers });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return {
    table,
    status: res.status,
    code: body?.code ?? null,
    ok: res.ok,
  };
}

async function probeRpc(fnName, payload = {}) {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return {
    rpc: fnName,
    status: res.status,
    code: body?.code ?? null,
    message: body?.message ?? null,
    ok: res.ok,
  };
}

const tables = ['pos_bills', 'stations', 'wallet_members', 'member_wallets', 'wallet_transactions'];
const rpcs = [
  ['rd_get_wallet_home_overview', {}],
  ['rd_list_wallet_members', {}],
  ['rd_get_wallet_expiry_queue', {}],
  ['rd_topup_wallet_member_split', {}],
  ['rd_deduct_wallet_member', {}],
  ['rd_update_wallet_member_profile', {}],
  ['rd_update_wallet_member_status', {}],
];

console.log(`Checking Supabase project: ${new URL(supabaseUrl).host}`);
for (const table of tables) {
  const out = await probeRest(table);
  console.log(`TABLE ${out.table}: HTTP ${out.status}${out.code ? ` (${out.code})` : ''}`);
}
for (const [fn, payload] of rpcs) {
  const out = await probeRpc(fn, payload);
  console.log(`RPC ${out.rpc}: HTTP ${out.status}${out.code ? ` (${out.code})` : ''}`);
}
