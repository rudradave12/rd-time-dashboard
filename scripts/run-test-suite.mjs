#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import process from 'node:process';

process.env.TZ = 'Asia/Kolkata';

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const commands = [
  ['node', ['scripts/test-production-readiness.mjs']],
  ['node', ['scripts/test-time-presentation.cjs']],
  ['node', ['scripts/test-midnight-and-operations-boundary.mjs']],
  ['node', ['scripts/test-session-availability-and-state.mjs']],
  ['node', ['scripts/run-ts-unit-tests.mjs']],
  ['node', ['scripts/test-pos-billing.mjs']],
  ['node', ['scripts/test-pos-exports.mjs']],
  ['node', ['scripts/test-pos-db-migrations.mjs']],
  ['node', ['scripts/test-digital-wallet-migration.mjs']],
  ['node', ['scripts/test-booking-food-and-payment.mjs']],
  ['node', ['scripts/test-backend-integration-reconciliation.mjs']],
  ['node', ['scripts/test-history-integrity.mjs']],
  ['node', ['scripts/test-next-available-mode.mjs', '--unit-only']],
  ['node', ['scripts/test-upgrade-regressions.mjs']],
  ['node', ['scripts/test-production-cutover-migrations.mjs']],
  ['node', ['scripts/test-stage15-deploy-gates.mjs']],
  ['node', ['scripts/security-audit-gate.mjs']],
  [
    npmCmd,
    [
      '--workspace=@rd-dashboard/server',
      'exec',
      '--',
      'tsx',
      '--test',
      'src/services/deviceSessionService.test.ts',
      'src/services/firebaseAdminService.test.ts',
      'src/services/supabaseCapabilitiesProbe.test.ts',
      'src/middleware/roleAccess.test.ts',
    ],
  ],
];

for (const [cmd, args] of commands) {
  const label = `${cmd} ${args.join(' ')}`;
  console.log(`\n>>> Running: ${label}`);
  const bin = cmd === 'node' ? process.execPath : process.platform === 'win32' ? 'cmd.exe' : cmd;
  const finalArgs = process.platform === 'win32' && cmd.endsWith('.cmd') ? ['/d', '/s', '/c', cmd, ...args] : args;
  const result = spawnSync(bin, finalArgs, {
    stdio: 'inherit',
    env: { ...process.env, TZ: 'Asia/Kolkata' },
    shell: false,
  });
  if (result.error) {
    console.error(`Failed to launch ${label}:`, result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

console.log(`\nAll ${commands.length} test suite commands PASSED.\n`);
