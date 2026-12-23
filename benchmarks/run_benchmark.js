#!/usr/bin/env node
/**
 * Reproducible Benchmark Runner (`npm run benchmark`).
 *
 * Uses `k6 run benchmarks/loadtest.js` when `k6` is installed; otherwise spawns
 * an isolated ephemeral RoadGuard gateway and executes a real 50->200 VU
 * concurrent HTTP benchmark measuring:
 *   - Cache HIT reads (`GET /api/reports`)
 *   - Cache MISS reads (`GET /api/reports?search=miss-...`)
 *   - Idempotent writes (`POST /api/reports` with unique `Idempotency-Key`)
 *
 * Prints actual host specs (CPU, RAM, OS, Node) and writes zero fabricated numbers.
 */

import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');

function hasK6() {
  const res = spawnSync('which', ['k6'], { stdio: 'ignore' });
  return res.status === 0;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

function summarize(name, samples, errors) {
  const sorted = [...samples].sort((a, b) => a - b);
  const total = samples.length + errors;
  return {
    name,
    requests: total,
    errors,
    errorRatePct: total === 0 ? 0 : Number(((errors / total) * 100).toFixed(2)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
  };
}

async function waitForHealth(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}/api/health`);
}

async function runPhase({ name, concurrency, totalRequests, fn }) {
  const samples = [];
  let errors = 0;
  let nextIdx = 0;
  const t0 = performance.now();

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= totalRequests) break;
      const s0 = performance.now();
      try {
        const ok = await fn(i);
        const dt = performance.now() - s0;
        if (ok) samples.push(dt);
        else errors += 1;
      } catch {
        errors += 1;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
  const summary = summarize(name, samples, errors);
  return { ...summary, rps: Number(((samples.length + errors) / elapsedSec).toFixed(1)), elapsedSec: Number(elapsedSec.toFixed(2)) };
}

async function main() {
  if (hasK6() && process.env.BENCH_FORCE_NODE !== '1') {
    const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:5001';
    const child = spawn('k6', ['run', path.join(__dirname, 'loadtest.js')], {
      stdio: 'inherit',
      env: { ...process.env, BASE_URL: baseUrl },
    });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  const port = Number(process.env.BENCH_PORT || 4592);
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn('node', [path.join(SERVER_DIR, 'index.js')], {
    cwd: SERVER_DIR,
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), LOG_LEVEL: 'silent' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth(baseUrl);

    // Warm default cache once
    await fetch(`${baseUrl}/api/reports`);

    const runId = Date.now();
    const hitStats = await runPhase({
      name: 'GET /api/reports (Cache HIT, 200 concurrent)',
      concurrency: 200,
      totalRequests: 2000,
      fn: async () => {
        const res = await fetch(`${baseUrl}/api/reports`);
        return res.status === 200 && res.headers.get('x-cache') === 'HIT';
      },
    });

    const missStats = await runPhase({
      name: 'GET /api/reports?search=... (Cache MISS, 100 concurrent)',
      concurrency: 100,
      totalRequests: 600,
      fn: async (i) => {
        const res = await fetch(`${baseUrl}/api/reports?search=miss-${runId}-${i}`);
        return res.status === 200 && res.headers.get('x-cache') === 'MISS';
      },
    });

    const writeStats = await runPhase({
      name: 'POST /api/reports (Idempotency-Key, 50 concurrent)',
      concurrency: 50,
      totalRequests: 250,
      fn: async (i) => {
        const res = await fetch(`${baseUrl}/api/reports`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `bench-${runId}-${i}`,
          },
          body: JSON.stringify({
            location: `Bench Arterial ${i}`,
            damage: 'Large Crack',
            locality: 'Park Street',
            city: 'Kolkata',
            state: 'West Bengal',
          }),
        });
        return res.status === 201 || res.status === 200;
      },
    });

    const cpus = os.cpus();
    const host = {
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpu: `${cpus[0]?.model || 'unknown'} (${cpus.length} cores)`,
      ramGb: (os.totalmem() / 1024 ** 3).toFixed(1),
      node: process.version,
      runner: 'Node.js native fallback (k6 not installed on host; k6 script at benchmarks/loadtest.js)',
    };

    console.log(JSON.stringify({ host, results: [hitStats, missStats, writeStats] }, null, 2));
  } finally {
    proc.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => { proc.kill('SIGKILL'); resolve(); }, 1500);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }
}

main().catch((err) => {
  console.error('Benchmark failed:', err.message);
  process.exit(1);
});
