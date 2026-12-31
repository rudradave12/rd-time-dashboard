import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const projectRoot = path.resolve(__dirname, '..', '..', '..');
export const baselineFixturePath = path.join(projectRoot, 'tests', 'pg17', 'fixtures', 'live-prod-schema-complete-baseline.sql');
export const migrationsDir = path.join(projectRoot, 'supabase', 'migrations');

const defaultWinBin = 'C:\\Program Files\\PostgreSQL\\17\\bin';
export const binDir =
  process.env.RD_PG17_BIN_DIR ||
  (fs.existsSync(defaultWinBin) ? defaultWinBin : '/tmp/pg17/root/usr/lib/postgresql/17/bin');
export const psqlBin = fs.existsSync(path.join(binDir, 'psql.exe'))
  ? path.join(binDir, 'psql.exe')
  : fs.existsSync(path.join(binDir, 'psql'))
    ? path.join(binDir, 'psql')
    : 'psql';

export const pgHost = process.env.RD_PG17_HOST || '127.0.0.1';
export const pgPort = process.env.RD_PG17_PORT || '55439';
export const pgUser = process.env.RD_PG17_USER || 'postgres';
export const pgAdminDb = process.env.RD_PG17_ADMIN_DB || 'postgres';

const FORBIDDEN_HOST_TOKENS = ['dlswlqfmxmcbqtdzsfjf', '.supabase.co', 'pooler.supabase.com'];
for (const token of FORBIDDEN_HOST_TOKENS) {
  if (pgHost.toLowerCase().includes(token)) {
    throw new Error(`Refusing to target forbidden host containing "${token}".`);
  }
}

export const ADMIN_UID = 'rdTestAdminFirebaseUid000001';
export const STAFF_UID = 'rdTestStaffFirebaseUid000002';
export const INACTIVE_UID = 'rdTestInactFirebaseUid000003';
export const UNKNOWN_UID = 'rdTestUnkwnFirebaseUid000999';

function runPsql(db, args, sqlInput) {
  return spawnSync(psqlBin, ['-h', pgHost, '-p', pgPort, '-U', pgUser, '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], {
    input: sqlInput,
    env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
  });
}

export function execSql(db, sql) {
  const res = runPsql(db, ['-t', '-A', '-f', '-'], sql);
  if (res.status !== 0) {
    throw new Error(`SQL failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return (res.stdout || '').trim();
}

export function execSqlFile(db, filePath) {
  const res = runPsql(db, ['-f', filePath]);
  if (res.status !== 0) {
    throw new Error(`SQL file failed (${filePath}): ${res.stderr || res.stdout}`);
  }
}

export function execSqlAllowError(db, sql) {
  const wrapped = `\\set VERBOSITY verbose\n${sql}`;
  const res = spawnSync(psqlBin, ['-h', pgHost, '-p', pgPort, '-U', pgUser, '-d', db, '-X', '-q', '-t', '-A', '-f', '-'], {
    input: wrapped,
    env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
  });
  const stderr = (res.stderr || '').trim();
  const stdout = (res.stdout || '').trim();
  const sqlstateMatch = stderr.match(/ERROR:\s+([0-9A-Z]{5}):/);
  const hasErr = /ERROR:/i.test(stderr);
  return {
    ok: !hasErr && res.status === 0,
    sqlstate: sqlstateMatch ? sqlstateMatch[1] : null,
    stderr,
    stdout,
  };
}

export function createIsolatedProdCloneDb(prefix = 'rd_test') {
  const versionNum = Number(execSql(pgAdminDb, 'SHOW server_version_num;'));
  if (!Number.isInteger(versionNum) || Math.floor(versionNum / 10000) !== 17) {
    throw new Error(`Expected PostgreSQL 17.x, got ${versionNum}`);
  }
  const dbName = `${prefix}_${Date.now()}_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  execSql(pgAdminDb, `CREATE DATABASE "${dbName}";`);
  try {
    execSqlFile(dbName, baselineFixturePath);
    execSql(
      dbName,
      `
      INSERT INTO rd_internal.firebase_staff_allowlist (firebase_uid, account_role, active, notes) VALUES
        ('${ADMIN_UID}', 'admin', true, 'Test Firebase Admin'),
        ('${STAFF_UID}', 'staff', true, 'Test Firebase Staff'),
        ('${INACTIVE_UID}', 'staff', false, 'Inactive Staff')
      ON CONFLICT (firebase_uid) DO UPDATE SET account_role = excluded.account_role, active = excluded.active;
      `,
    );
  } catch (err) {
    dropIsolatedDb(dbName);
    throw err;
  }
  return dbName;
}

export function dropIsolatedDb(dbName) {
  try {
    execSql(pgAdminDb, `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
  } catch {
    // ignore cleanup error
  }
}

export function execJsonSql(db, sql) {
  const out = execSql(db, sql);
  const lastLine = out.split(/\r?\n/).filter(Boolean).pop();
  return JSON.parse(lastLine);
}

export function jwtSql(uid, { pgRole = 'authenticated', provider = 'password', issuer = 'https://securetoken.google.com/rd-time-management-web', audience = 'rd-time-management-web', sessionVer = null } = {}) {
  const claims = {
    role: pgRole,
    iss: issuer,
    aud: audience,
    sub: uid,
    firebase: { sign_in_provider: provider },
    ...(sessionVer !== null ? { session_ver: String(sessionVer) } : {}),
  };
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', '${pgRole}', false);
      PERFORM set_config('request.jwt.claims', '${JSON.stringify(claims).replace(/'/g, "''")}', false);
    END $$;
    SET ROLE ${pgRole};
  `;
}

export function anonSql() {
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', 'anon', false);
      PERFORM set_config('request.jwt.claims', '{"role":"anon"}', false);
    END $$;
    SET ROLE anon;
  `;
}

export function serviceRoleSql() {
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', false);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role","sub":"service_role"}', false);
    END $$;
    SET ROLE service_role;
  `;
}

export function openPsqlSession(dbName) {
  const child = spawn(psqlBin, ['-h', pgHost, '-p', pgPort, '-U', pgUser, '-d', dbName, '-X', '-q', '-t', '-A'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  let errBuf = '';
  const listeners = [];

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    checkDone();
  });
  child.stderr.on('data', (chunk) => {
    errBuf += chunk.toString();
    checkDone();
  });

  function checkDone() {
    while (listeners.length > 0) {
      const marker = listeners[0].marker;
      const idx = buf.indexOf(marker);
      if (idx === -1) break;
      const item = listeners.shift();
      const out = buf.slice(0, idx).trim();
      buf = buf.slice(idx + marker.length);
      const err = errBuf.trim();
      errBuf = '';
      const sqlstateMatch = err.match(/ERROR:\s+([0-9A-Z]{5}):/);
      item.resolve({ out, err, sqlstate: sqlstateMatch ? sqlstateMatch[1] : null });
    }
  }

  let seq = 0;
  return {
    query(sql) {
      return new Promise((resolve) => {
        seq += 1;
        const marker = `__RD_END_${seq}_${Math.random().toString(36).slice(2)}__`;
        listeners.push({ marker, resolve });
        child.stdin.write(`\\set VERBOSITY verbose\n${sql}\nSELECT '${marker}';\n`);
      });
    },
    close() {
      try {
        child.stdin.end('\\q\n');
      } catch {
        // ignore
      }
      child.kill();
    },
  };
}

export async function runTestRunner(suiteName, fn) {
  let passed = 0;
  let failed = 0;
  async function test(name, body) {
    try {
      await body();
      passed += 1;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`\n=== ${suiteName} ===`);
  await fn(test);
  console.log(`Summary (${suiteName}): ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}
