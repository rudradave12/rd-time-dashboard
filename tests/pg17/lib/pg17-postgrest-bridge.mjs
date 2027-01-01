import http from 'node:http';
import crypto from 'node:crypto';
import { execSql, execSqlAllowError, openPsqlSession } from './pg17-harness.mjs';

function sqlQuoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sqlQuoteIdent(ident) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
    throw new Error(`Unsafe SQL identifier rejected: ${ident}`);
  }
  return `"${ident}"`;
}

function decodeJwtPayloadUnsafe(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function formatTypedSqlParam(val, pgType) {
  if (val === null || val === undefined) {
    return `NULL::${pgType}`;
  }
  const t = String(pgType || '').toLowerCase();
  if (t === 'jsonb' || t === 'json') {
    const serialized = typeof val === 'string' ? val : JSON.stringify(val);
    return `${sqlQuoteLiteral(serialized)}::${t}`;
  }
  if (t === 'boolean' || t === 'bool') {
    return val ? 'true::boolean' : 'false::boolean';
  }
  if (t === 'integer' || t === 'int4' || t === 'smallint' || t === 'int2' || t === 'bigint' || t === 'int8' || t === 'numeric') {
    const n = Number(val);
    if (!Number.isFinite(n)) {
      throw new Error(`Invalid numeric param for ${pgType}: ${String(val)}`);
    }
    return `${n}::${pgType}`;
  }
  if (t.endsWith('[]')) {
    const arr = Array.isArray(val) ? val : [];
    const baseType = t.slice(0, -2);
    if (arr.length === 0) return `ARRAY[]::${pgType}`;
    const items = arr.map((item) => formatTypedSqlParam(item, baseType));
    return `ARRAY[${items.join(', ')}]::${pgType}`;
  }
  if (typeof val === 'object') {
    return `${sqlQuoteLiteral(JSON.stringify(val))}::${pgType}`;
  }
  return `${sqlQuoteLiteral(String(val))}::${pgType}`;
}

function mapSqlErrorToPostgrestStatus(sqlstate, message) {
  const code = String(sqlstate || '').toUpperCase();
  if (code === '42501') {
    return { status: 403, code: '42501' };
  }
  if (code === '23505') {
    return { status: 409, code: '23505' };
  }
  if (code === '22023' || code === '22P02' || code === '23514' || code === '23503' || code === 'P0001') {
    return { status: 400, code: code || 'P0001' };
  }
  if (code === 'P0002' || /does not exist/i.test(String(message || ''))) {
    return { status: 404, code: code || 'PGRST202' };
  }
  return { status: 400, code: code || 'P0001' };
}

function extractPgErrorMessage(stderr) {
  const match = String(stderr || '').match(/ERROR:\s+(?:[0-9A-Z]{5}:\s*)?([^\n]+)/);
  return match ? match[1].trim() : String(stderr || 'Database RPC error').trim();
}

function buildPhoenixFrame(joinRef, ref, topic, event, payload) {
  return JSON.stringify({ join_ref: joinRef ?? null, ref: ref ?? null, topic, event, payload });
}

function computeWebSocketAccept(key) {
  return crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
}

function writeWsTextFrame(socket, text) {
  if (socket.destroyed || !socket.writable) return;
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function decodeWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b1 = buffer[offset];
    const b2 = buffer[offset + 1];
    const opcode = b1 & 0x0f;
    const masked = (b2 & 0x80) !== 0;
    let len = b2 & 0x7f;
    let hdrLen = 2;
    if (len === 126) {
      if (offset + 4 > buffer.length) break;
      len = buffer.readUInt16BE(offset + 2);
      hdrLen = 4;
    } else if (len === 127) {
      if (offset + 10 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(offset + 2));
      hdrLen = 10;
    }
    const maskBytesLen = masked ? 4 : 0;
    if (offset + hdrLen + maskBytesLen + len > buffer.length) break;
    const maskKey = masked ? buffer.subarray(offset + hdrLen, offset + hdrLen + 4) : null;
    const rawPayload = Buffer.from(
      buffer.subarray(offset + hdrLen + maskBytesLen, offset + hdrLen + maskBytesLen + len),
    );
    if (masked && maskKey) {
      for (let i = 0; i < rawPayload.length; i += 1) {
        rawPayload[i] ^= maskKey[i % 4];
      }
    }
    frames.push({ opcode, text: rawPayload.toString('utf8') });
    offset += hdrLen + maskBytesLen + len;
  }
  return { frames, remaining: buffer.subarray(offset) };
}

/**
 * Genuine PostgreSQL 17 HTTP PostgREST-Wire & Phoenix Realtime Bridge.
 * Executes ZERO application/accounting business logic in JavaScript:
 *   - Verifies incoming Firebase Auth ID tokens (via supplied verifyToken fn)
 *   - Introspects `pg_catalog.pg_proc` parameter signatures directly from PG17
 *   - Runs every RPC & REST SELECT inside PG17 transactions under `SET LOCAL ROLE authenticated|anon`
 *     with `request.jwt.claims` enforced by PostgreSQL RLS policies and triggers.
 */
export async function startPg17PostgrestBridge({
  dbName,
  verifyFirebaseToken,
  adminAuth = null,
  injectTransientRoleNetworkFailCount = 0,
  simulateDirectSupabaseOutage = false,
  spaHtmlHandler = null,
  serviceRoleKey = null,
}) {
  const procCache = new Map();
  const tableColumnsCache = new Map();
  const wsClients = new Set();
  let transientFailuresRemaining = injectTransientRoleNetworkFailCount;
  let directOutageEnabled = simulateDirectSupabaseOutage;
  let lastClaimsError = null;

  function loadProcSignatures(fnName) {
    if (procCache.has(fnName)) return procCache.get(fnName);
    const sql = `
      SELECT jsonb_agg(jsonb_build_object(
        'argNames', coalesce(p.proargnames, ARRAY[]::text[]),
        'argTypes', string_to_array(oidvectortypes(p.proargtypes), ', '),
        'argCount', p.pronargs,
        'retType', format_type(p.prorettype, null),
        'retSet', p.proretset
      ) ORDER BY p.pronargs DESC)
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = ${sqlQuoteLiteral(fnName)};
    `;
    const raw = execSql(dbName, sql);
    const parsed = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed) ? parsed : [];
    procCache.set(fnName, list);
    return list;
  }

  function loadTableColumns(tableName) {
    if (tableColumnsCache.has(tableName)) return tableColumnsCache.get(tableName);
    const raw = execSql(
      dbName,
      `SELECT coalesce(jsonb_agg(column_name), '[]'::jsonb)
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ${sqlQuoteLiteral(tableName)};`,
    );
    const cols = new Set(raw ? JSON.parse(raw) : []);
    tableColumnsCache.set(tableName, cols);
    return cols;
  }

  function resolveProcOverload(fnName, paramsObj) {
    const overloads = loadProcSignatures(fnName);
    if (overloads.length === 0) return null;
    const providedKeys = Object.keys(paramsObj || {});
    if (overloads.length === 1) return overloads[0];

    // Pick best matching overload containing all provided keys
    let best = null;
    for (const ov of overloads) {
      const argNames = (ov.argNames || []).slice(0, ov.argCount);
      const allProvidedKnown = providedKeys.every((k) => argNames.includes(k));
      if (allProvidedKnown) {
        if (!best || ov.argCount < best.argCount) best = ov;
      }
    }
    return best || overloads[0];
  }

  function buildClaimsSql(claimsObj) {
    if (!claimsObj) {
      return `
        SET LOCAL ROLE anon;
        SELECT set_config('request.jwt.claim.role', 'anon', true);
        SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
      `;
    }
    const roleName = claimsObj.role === 'service_role' ? 'service_role' : 'authenticated';
    return `
      SET LOCAL ROLE ${roleName};
      SELECT set_config('request.jwt.claim.role', ${sqlQuoteLiteral(roleName)}, true);
      SELECT set_config('request.jwt.claims', ${sqlQuoteLiteral(JSON.stringify(claimsObj))}, true);
    `;
  }

  function executePg17Rpc(fnName, paramsObj, claimsObj) {
    const ov = resolveProcOverload(fnName, paramsObj);
    if (!ov) {
      return {
        ok: false,
        status: 404,
        body: { code: 'PGRST202', message: `Could not find function public.${fnName} in schema cache` },
      };
    }

    const argNames = (ov.argNames || []).slice(0, ov.argCount);
    const argTypes = ov.argTypes || [];
    const argAssignments = [];
    for (let i = 0; i < argNames.length; i += 1) {
      const name = argNames[i];
      if (!name || !(name in (paramsObj || {}))) continue;
      argAssignments.push(`${sqlQuoteIdent(name)} := ${formatTypedSqlParam(paramsObj[name], argTypes[i] || 'text')}`);
    }
    if (argAssignments.length === 0 && Object.keys(paramsObj || {}).length > 0 && argNames.length === 0) {
      const keys = Object.keys(paramsObj);
      for (let i = 0; i < keys.length && i < argTypes.length; i += 1) {
        argAssignments.push(formatTypedSqlParam(paramsObj[keys[i]], argTypes[i] || 'text'));
      }
    }

    const callSql = `public.${sqlQuoteIdent(fnName)}(${argAssignments.join(', ')})`;
    const retExpr = ov.retType === 'void'
      ? `SELECT 'null'::text;`
      : ov.retSet
        ? `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text FROM ${callSql} AS r;`
        : `SELECT coalesce(to_jsonb(${callSql}), 'null'::jsonb)::text;`;

    const fullSql = `
      BEGIN;
      ${buildClaimsSql(claimsObj)}
      ${retExpr}
      COMMIT;
    `;
    const res = execSqlAllowError(dbName, fullSql);
    if (!res.ok) {
      const mapped = mapSqlErrorToPostgrestStatus(res.sqlstate, res.stderr);
      return {
        ok: false,
        status: mapped.status,
        body: {
          code: mapped.code,
          message: extractPgErrorMessage(res.stderr),
        },
      };
    }

    const lines = res.stdout.split(/\r?\n/).filter((l) => l.length > 0);
    const jsonLine = lines[lines.length - 1] ?? 'null';
    let data = null;
    try {
      data = JSON.parse(jsonLine);
    } catch {
      data = jsonLine;
    }
    return { ok: true, status: 200, body: data };
  }

  function executePg17TableGet(tableName, queryUrl, claimsObj) {
    const cols = loadTableColumns(tableName);
    if (cols.size === 0) {
      return { ok: false, status: 404, body: { code: 'PGRST205', message: `Table ${tableName} not found` } };
    }
    const whereClauses = [];
    let orderSql = '';
    let limitSql = '';

    for (const [key, val] of queryUrl.searchParams.entries()) {
      if (key === 'select') continue;
      if (key === 'order') {
        const [col, dir] = val.split('.');
        if (cols.has(col)) {
          orderSql = `ORDER BY ${sqlQuoteIdent(col)} ${String(dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC'}`;
        }
        continue;
      }
      if (key === 'limit') {
        const n = Number(val);
        if (Number.isInteger(n) && n >= 0) limitSql = `LIMIT ${n}`;
        continue;
      }
      if (cols.has(key)) {
        if (val.startsWith('eq.')) {
          whereClauses.push(`${sqlQuoteIdent(key)} = ${sqlQuoteLiteral(val.slice(3))}`);
        } else if (val.startsWith('in.(') && val.endsWith(')')) {
          const items = val
            .slice(4, -1)
            .split(',')
            .map((x) => sqlQuoteLiteral(x.trim()));
          if (items.length > 0) {
            whereClauses.push(`${sqlQuoteIdent(key)} IN (${items.join(', ')})`);
          }
        }
      }
    }

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const sql = `
      BEGIN;
      ${buildClaimsSql(claimsObj)}
      SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text
      FROM (
        SELECT * FROM public.${sqlQuoteIdent(tableName)}
        ${whereSql}
        ${orderSql}
        ${limitSql}
      ) AS r;
      COMMIT;
    `;
    const res = execSqlAllowError(dbName, sql);
    if (!res.ok) {
      const mapped = mapSqlErrorToPostgrestStatus(res.sqlstate, res.stderr);
      return { ok: false, status: mapped.status, body: { code: mapped.code, message: extractPgErrorMessage(res.stderr) } };
    }
    const lines = res.stdout.split(/\r?\n/).filter(Boolean);
    const jsonLine = lines[lines.length - 1] ?? '[]';
    return { ok: true, status: 200, body: JSON.parse(jsonLine) };
  }

  function broadcastRealtime(tables) {
    for (const client of wsClients) {
      for (const topic of client.topics) {
        const subId = client.topicSubIds.get(topic);
        for (const table of tables) {
          const frame = buildPhoenixFrame(null, null, topic, 'postgres_changes', {
            ids: [subId || 1],
            data: {
              schema: 'public',
              table,
              type: 'UPDATE',
              commit_timestamp: new Date().toISOString(),
              record: {},
              old_record: {},
              errors: null,
            },
          });
          writeWsTextFrame(client.socket, frame);
        }
      }
    }
  }

  function tablesAffectedByRpc(fnName) {
    if (fnName.startsWith('rd_pos_')) return ['pos_bills', 'pos_bill_payments', 'wallet_transactions', 'wallet_members', 'member_wallets'];
    if (fnName.startsWith('rd_wallet_') || fnName.includes('wallet')) return ['wallet_members', 'member_wallets', 'wallet_transactions'];
    if (fnName.includes('session_bill') || fnName.includes('session_food')) return ['session_bills', 'session_food_orders', 'session_food_order_events', 'sessions'];
    if (fnName.includes('session') || fnName === 'rd_apply_mutation') return ['sessions', 'bookings', 'session_bills', 'session_food_orders'];
    return [];
  }

  async function resolveCallerClaims(req) {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || token === 'pg17-bridge-publishable-key') return { ok: true, claims: null, token: '' };
    if (serviceRoleKey && token === serviceRoleKey) {
      return { ok: true, claims: { role: 'service_role', sub: 'service_role' }, token };
    }
    if (typeof verifyFirebaseToken === 'function') {
      try {
        const decoded = await verifyFirebaseToken(token);
        const sub = decoded?.sub || decoded?.uid;
        if (!decoded || !sub) {
          return { ok: false, status: 401, body: { code: 'PGRST301', message: 'Invalid Firebase JWT' } };
        }
        return { ok: true, claims: { ...decoded, sub }, token };
      } catch (err) {
        lastClaimsError = err instanceof Error ? err.message : String(err);
        return { ok: false, status: 401, body: { code: 'PGRST301', message: lastClaimsError } };
      }
    }
    const decoded = decodeJwtPayloadUnsafe(token);
    if (!decoded) return { ok: false, status: 401, body: { code: 'PGRST301', message: 'Malformed JWT' } };
    return { ok: true, claims: decoded, token };
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type, accept-profile, content-profile, prefer, x-supabase-api-version');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = {};
      if (rawBody.trim()) {
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          jsonBody = {};
        }
      }

      // Same-origin health & capabilities
      if (reqUrl.pathname === '/api/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'ok',
          capabilities: {
            deviceSessionsPersistent: true,
            deviceSessionsPersistentReady: true,
            firebaseAdminRevocationConfigured: Boolean(adminAuth),
            supabaseBackendConfigured: true,
            walletSplitSupported: true,
            productionReady: true,
          },
        }));
        return;
      }

      // Same-origin /api/auth/role fallback backed directly by PG17
      if (reqUrl.pathname === '/api/auth/role' && req.method === 'POST') {
        const caller = await resolveCallerClaims(req);
        if (!caller.ok) {
          res.writeHead(caller.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ allowed: false, code: 'TOKEN_INVALID_OR_EXPIRED', error: caller.body.message }));
          return;
        }
        if (!caller.claims) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'AUTH_TOKEN_MISSING', error: 'Missing Firebase ID token.' }));
          return;
        }
        const roleRes = executePg17Rpc('rd_get_current_firebase_role', {}, caller.claims);
        if (roleRes.ok && (roleRes.body === 'admin' || roleRes.body === 'staff')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ allowed: true, role: roleRes.body }));
          return;
        }
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          allowed: false,
          role: null,
          code: 'ACCOUNT_NOT_AUTHORIZED',
          error: 'This account is not approved for RD Game Zone dashboard access. Contact an administrator.',
        }));
        return;
      }

      // Device session endpoints backed by PG17 rd_backend_* RPCs + Emulator admin claims
      if (reqUrl.pathname.startsWith('/api/auth/session/') && req.method === 'POST') {
        const caller = await resolveCallerClaims(req);
        if (!caller.ok || !caller.claims) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'FIREBASE_AUTH_REQUIRED', error: 'Firebase authentication is required.' }));
          return;
        }
        const roleRes = executePg17Rpc('rd_get_current_firebase_role', {}, caller.claims);
        if (!roleRes.ok || (roleRes.body !== 'admin' && roleRes.body !== 'staff')) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'ROLE_UNAUTHORIZED', error: 'Approved Firebase staff or admin account is required.' }));
          return;
        }
        const serviceClaims = { role: 'service_role', sub: 'service_role' };
        const action = reqUrl.pathname.split('/').pop();
        if (action === 'check') {
          const sid = jsonBody.sessionId || `sess_${crypto.randomUUID().replace(/-/g, '')}`;
          const rpc = executePg17Rpc('rd_backend_check_or_claim_staff_session', {
            p_firebase_uid: caller.claims.sub,
            p_session_id: sid,
            p_device_id: `dev_${sid.slice(0, 12)}`,
            p_device_label: jsonBody.deviceLabel || 'Test Browser',
            p_ttl_hours: 12,
          }, serviceClaims);
          if (rpc.ok && adminAuth && rpc.body?.sessionVersion) {
            await adminAuth.setCustomUserClaims(caller.claims.sub, {
              role: 'authenticated',
              session_ver: String(rpc.body.sessionVersion),
            }).catch(() => {});
            executePg17Rpc('rd_backend_mark_session_ver_enforced', {
              p_firebase_uid: caller.claims.sub,
              p_require_session_ver: true,
            }, serviceClaims);
            rpc.body.refreshIdToken = true;
          }
          res.writeHead(rpc.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rpc.body));
          return;
        }
        if (action === 'takeover') {
          const sid = jsonBody.sessionId || `sess_${crypto.randomUUID().replace(/-/g, '')}`;
          const rpc = executePg17Rpc('rd_backend_takeover_staff_session', {
            p_firebase_uid: caller.claims.sub,
            p_session_id: sid,
            p_device_id: `dev_${sid.slice(0, 12)}`,
            p_device_label: jsonBody.deviceLabel || 'Test Browser',
            p_idempotency_key: jsonBody.idempotencyKey || `tk_${Date.now()}`,
            p_ttl_hours: 12,
          }, serviceClaims);
          if (rpc.ok && adminAuth && rpc.body?.sessionVersion) {
            await adminAuth.revokeRefreshTokens(caller.claims.sub).catch(() => {});
            await adminAuth.setCustomUserClaims(caller.claims.sub, {
              role: 'authenticated',
              session_ver: String(rpc.body.sessionVersion),
            }).catch(() => {});
            executePg17Rpc('rd_backend_mark_session_ver_enforced', {
              p_firebase_uid: caller.claims.sub,
              p_require_session_ver: true,
            }, serviceClaims);
          }
          res.writeHead(rpc.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rpc.body));
          return;
        }
        if (action === 'heartbeat') {
          const rpc = executePg17Rpc('rd_backend_verify_staff_session', {
            p_firebase_uid: caller.claims.sub,
            p_session_id: jsonBody.sessionId || '',
            p_session_version: jsonBody.sessionVersion ?? null,
          }, serviceClaims);
          res.writeHead(rpc.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rpc.body));
          return;
        }
        if (action === 'signout') {
          const rpc = executePg17Rpc('rd_backend_release_staff_session', {
            p_firebase_uid: caller.claims.sub,
            p_session_id: jsonBody.sessionId || '',
          }, serviceClaims);
          res.writeHead(rpc.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rpc.body));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unknown session endpoint' }));
        return;
      }

      // Simulated direct Supabase network failure / transient role outage for resilience testing
      if (reqUrl.pathname === '/rest/v1/rpc/rd_get_current_firebase_role') {
        if (directOutageEnabled) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'PGRST002', message: 'Simulated direct Supabase role outage' }));
          return;
        }
        if (transientFailuresRemaining > 0) {
          transientFailuresRemaining -= 1;
          req.socket.destroy();
          return;
        }
      }

      // Direct PostgREST RPC endpoint: /rest/v1/rpc/:fnName
      if (reqUrl.pathname.startsWith('/rest/v1/rpc/') && req.method === 'POST') {
        const fnName = decodeURIComponent(reqUrl.pathname.slice('/rest/v1/rpc/'.length));
        const caller = await resolveCallerClaims(req);
        if (!caller.ok) {
          res.writeHead(caller.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(caller.body));
          return;
        }
        const rpcRes = executePg17Rpc(fnName, jsonBody, caller.claims);
        if (rpcRes.ok) {
          const affected = tablesAffectedByRpc(fnName);
          if (affected.length > 0) broadcastRealtime(affected);
        }
        res.writeHead(rpcRes.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rpcRes.body));
        return;
      }

      // Direct PostgREST table query endpoint: /rest/v1/:table
      if (reqUrl.pathname.startsWith('/rest/v1/') && req.method === 'GET') {
        const tableName = decodeURIComponent(reqUrl.pathname.slice('/rest/v1/'.length));
        const caller = await resolveCallerClaims(req);
        if (!caller.ok) {
          res.writeHead(caller.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(caller.body));
          return;
        }
        const getRes = executePg17TableGet(tableName, reqUrl, caller.claims);
        res.writeHead(getRes.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(getRes.body));
        return;
      }

      if (spaHtmlHandler && req.method === 'GET' && !reqUrl.pathname.startsWith('/api/') && !reqUrl.pathname.startsWith('/rest/') && !reqUrl.pathname.startsWith('/realtime/')) {
        spaHtmlHandler(req, res, reqUrl);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unhandled path: ${req.method} ${reqUrl.pathname}` }));
    });
  });

  // Phoenix WebSocket server for `@supabase/supabase-js` `.channel(...).on('postgres_changes', ...)`
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = computeWebSocketAccept(key);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const client = {
      socket,
      topics: new Set(),
      topicSubIds: new Map(),
      buffer: Buffer.alloc(0),
    };
    wsClients.add(client);

    socket.on('data', (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      const decoded = decodeWsFrames(client.buffer);
      client.buffer = decoded.remaining;
      for (const frame of decoded.frames) {
        if (frame.opcode === 0x8) {
          socket.end();
          return;
        }
        if (frame.opcode === 0x1) {
          try {
            const msg = JSON.parse(frame.text);
            if (msg.event === 'phx_join') {
              client.topics.add(msg.topic);
              const pgSubs = Array.isArray(msg.payload?.config?.postgres_changes)
                ? msg.payload.config.postgres_changes
                : [];
              const subIds = pgSubs.map((s, idx) => ({ id: idx + 1, ...s }));
              if (subIds.length > 0) client.topicSubIds.set(msg.topic, subIds[0].id);
              writeWsTextFrame(socket, buildPhoenixFrame(msg.join_ref, msg.ref, msg.topic, 'phx_reply', {
                status: 'ok',
                response: { postgres_changes: subIds },
              }));
            } else if (msg.event === 'heartbeat') {
              writeWsTextFrame(socket, buildPhoenixFrame(null, msg.ref, 'phoenix', 'phx_reply', { status: 'ok', response: {} }));
            } else if (msg.event === 'phx_leave') {
              client.topics.delete(msg.topic);
              writeWsTextFrame(socket, buildPhoenixFrame(msg.join_ref, msg.ref, msg.topic, 'phx_reply', { status: 'ok', response: {} }));
            }
          } catch {
            // ignore non-json frames
          }
        }
      }
    });
    socket.on('close', () => wsClients.delete(client));
    socket.on('error', () => wsClients.delete(client));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setDirectSupabaseOutage(enabled) {
      directOutageEnabled = Boolean(enabled);
    },
    setTransientRoleFailCount(count) {
      transientFailuresRemaining = Math.max(0, Number(count) || 0);
    },
    close() {
      for (const c of wsClients) {
        try { c.socket.destroy(); } catch {}
      }
      wsClients.clear();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
