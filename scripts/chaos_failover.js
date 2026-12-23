#!/usr/bin/env node
/**
 * One-Command Chaos Failover Verification Script (`npm run demo:chaos`).
 *
 * Exact 5-step execution flow:
 *   1. Send a baseline write to Ballygunge (:4101) and assert 201 Created.
 *   2. Stop Ballygunge (`docker compose stop node-ballygunge` when running in
 *      Docker, or terminates the spawned ephemeral node process in local mode)
 *      while firing 20 concurrent writes at the Gateway.
 *   3. Assert zero dropped writes and verify `X-Failover: true` headers.
 *   4. Restart Ballygunge and invoke `POST /api/topology/reconcile/ballygunge`.
 *   5. Assert Ballygunge's record count matches central Firestore and print PASS/FAIL.
 *
 * Modes:
 *   - Default (auto): uses Docker Compose if `roadguard-node-ballygunge` is running;
 *     otherwise spawns an isolated ephemeral gateway + Ballygunge node for a 100%
 *     self-contained reproducible proof with zero external prerequisites.
 *   - CHAOS_MODE=docker: forces Docker Compose container stop/start.
 */

import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');

function hasRunningDockerNode() {
  try {
    const out = execSync('docker ps --filter name=roadguard-node-ballygunge --format "{{.Names}}"', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return out.includes('roadguard-node-ballygunge');
  } catch {
    return false;
  }
}

async function waitForHealth(healthUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(healthUrl);
      if (r.ok) return true;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for health at ${healthUrl}`);
}

function spawnNodeProcess(port, envExtras) {
  return spawn('node', [path.join(SERVER_DIR, 'nodes', 'regionalServer.js')], {
    cwd: SERVER_DIR,
    env: { ...process.env, LEVEL: 'locality', REGION: 'Ballygunge', PORT: String(port), LOG_LEVEL: 'silent', ...envExtras },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function spawnGatewayProcess(port, ballyPort) {
  return spawn('node', [path.join(SERVER_DIR, 'index.js')], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(port),
      NODE_BALLYGUNGE_URL: `http://127.0.0.1:${ballyPort}`,
      NODE_FORWARD_TIMEOUT_MS: '800',
      LOG_LEVEL: 'silent',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopChild(proc) {
  if (!proc || proc.killed) return;
  proc.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => { proc.kill('SIGKILL'); resolve(); }, 2000);
    proc.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

async function main() {
  const forceDocker = process.env.CHAOS_MODE === 'docker';
  const useDocker = forceDocker || hasRunningDockerNode();
  const modeLabel = useDocker ? 'docker-compose' : 'ephemeral-local-mesh';

  const gatewayUrl = useDocker ? (process.env.GATEWAY_URL || 'http://localhost:4000') : 'http://127.0.0.1:4590';
  const ballyUrl = useDocker ? (process.env.BALLY_URL || 'http://localhost:4101') : 'http://127.0.0.1:4591';

  let gatewayProc = null;
  let ballyProc = null;
  const startedAt = performance.now();

  console.log(`\n=== RoadGuard Chaos Failover Verification (${modeLabel}) ===`);

  try {
    if (!useDocker) {
      ballyProc = spawnNodeProcess(4591);
      gatewayProc = spawnGatewayProcess(4590, 4591);
      await Promise.all([waitForHealth(`${ballyUrl}/health`), waitForHealth(`${gatewayUrl}/api/health`)]);
    }

    // Authenticate (demo token or admin login) so POST /api/topology/reconcile/ballygunge succeeds
    const authRes = await fetch(`${gatewayUrl}/api/auth/demo`, { method: 'POST' });
    assert.equal(authRes.status, 200, `Demo auth failed with ${authRes.status}`);
    const { token } = await authRes.json();

    // STEP 1: Baseline write to Ballygunge (:4101)
    const baselineRes = await fetch(`${ballyUrl}/reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        location: 'Ballygunge Baseline Check',
        damage: 'Large Crack',
        locality: 'Ballygunge',
        city: 'Kolkata',
        state: 'West Bengal',
      }),
    });
    assert.equal(baselineRes.status, 201, `Step 1 expected 201, got ${baselineRes.status}`);
    const baselineData = await baselineRes.json();
    console.log(`[PASS] Step 1: Baseline write to Ballygunge succeeded (201 Created, id=${baselineData.report.id})`);

    // STEP 2: Stop Ballygunge while firing 20 concurrent writes at the Gateway
    if (useDocker) {
      execSync('docker compose stop node-ballygunge', { cwd: ROOT, stdio: 'inherit' });
    } else {
      await stopChild(ballyProc);
      ballyProc = null;
    }

    const tFailoverStart = performance.now();
    const writes = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        fetch(`${gatewayUrl}/api/reports`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `chaos-failover-${Date.now()}-${i}`,
          },
          body: JSON.stringify({
            location: `Gariahat Chaos Segment ${i + 1}`,
            damage: i % 2 === 0 ? 'Deep Pothole' : 'Surface Collapse',
            locality: 'Ballygunge',
            city: 'Kolkata',
            state: 'West Bengal',
          }),
        }).then(async (res) => ({
          status: res.status,
          failover: res.headers.get('x-failover'),
          body: await res.json(),
        }))
      )
    );
    const failoverElapsedMs = performance.now() - tFailoverStart;

    // STEP 3: Assert zero dropped writes & X-Failover: true
    const succeeded = writes.filter((w) => w.status === 201 || w.status === 200);
    const failoverFlagged = writes.filter((w) => w.failover === 'true');
    assert.equal(succeeded.length, 20, `Expected 20/20 writes saved, got ${succeeded.length}`);
    assert.equal(failoverFlagged.length, 20, `Expected 20/20 X-Failover: true headers, got ${failoverFlagged.length}`);
    console.log(`[PASS] Step 2-3: 20/20 concurrent writes survived outage with X-Failover: true in ${failoverElapsedMs.toFixed(1)} ms (0 dropped)`);

    // STEP 4: Restart Ballygunge & invoke POST /api/topology/reconcile/ballygunge
    if (useDocker) {
      execSync('docker compose start node-ballygunge', { cwd: ROOT, stdio: 'inherit' });
    } else {
      ballyProc = spawnNodeProcess(4591);
    }
    await waitForHealth(`${ballyUrl}/health`);

    const reconRes = await fetch(`${gatewayUrl}/api/topology/reconcile/ballygunge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(reconRes.status, 200, `Reconcile failed with ${reconRes.status}`);
    const reconBody = await reconRes.json();
    assert.equal(reconBody.replayed, 20, `Expected 20 replayed events, got ${reconBody.replayed}`);
    assert.equal(reconBody.remaining, 0, `Expected 0 remaining events, got ${reconBody.remaining}`);
    console.log(`[PASS] Step 4: Node recovered and replayed ${reconBody.replayed}/20 outbox events (0 remaining)`);

    // STEP 5: Assert Ballygunge record count matches central Firestore for those 20 chaos writes
    const [ballyListRes, centralListRes] = await Promise.all([
      fetch(`${ballyUrl}/reports`),
      fetch(`${gatewayUrl}/api/reports`),
    ]);
    const ballyIds = new Set((await ballyListRes.json()).reports.map((r) => r.id));
    const centralChaosIds = (await centralListRes.json()).reports
      .filter((r) => r.location?.startsWith('Gariahat Chaos Segment '))
      .map((r) => r.id);

    const missing = centralChaosIds.filter((id) => !ballyIds.has(id));
    assert.equal(centralChaosIds.length, 20, `Expected 20 chaos records in central Firestore, found ${centralChaosIds.length}`);
    assert.equal(missing.length, 0, `Missing ${missing.length} records on Ballygunge after replay: ${missing.join(', ')}`);

    console.log(`[PASS] Step 5: Ballygunge (${ballyIds.size} records) reconciled 100% with all 20 central failover writes`);
    console.log(`\n=== CHAOS FAILOVER SUMMARY: ALL 5/5 CHECKS PASSED in ${((performance.now() - startedAt) / 1000).toFixed(2)}s ===\n`);
  } finally {
    await stopChild(ballyProc);
    await stopChild(gatewayProc);
  }
}

main().catch((err) => {
  console.error('\n[FAIL] Chaos failover verification failed:', err.message);
  process.exit(1);
});
