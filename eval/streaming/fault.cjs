#!/usr/bin/env node
/* Consistency probe and fault injection on the ISOLATED stack (eval/streaming/stack.compose.yml, laptop, loopback).
 *   node eval/streaming/fault.cjs --out <results dir> --logs <log dir outside the repo> [--scenarios baseline,kill,duplicate,qdrant_restart,control] [--trials 3] [--probe-ms 200]
 * Env: PAPER_STREAM_PASSWORD (disposable). Resumable: a trial already in trials.jsonl is skipped.
 * Violations (observe() in lib.cjs): a reel partly searchable (some of its four document tables active, or active with Qdrant points missing),
 * old and new index attempts both active, a Qdrant point of the active (attempt, generation) with no PostgreSQL row.
 * After every trial the existing parity audit (scripts/ops/reel-qdrant-audit.cjs) runs over the whole collection. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const amqp = require('amqplib');
const L = require('./lib.cjs');
const { staleReady, orphanReport } = require('../../scripts/ops/reel-qdrant-audit.cjs');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = arg('out'), logsDir = arg('logs');
if (!out || !logsDir) throw new Error('--out and --logs are required');
const scenarios = arg('scenarios', 'baseline,kill,kill_in_persist,duplicate,qdrant_restart,control').split(',');
const trials = Number(arg('trials', '3')), probeMs = Number(arg('probe-ms', '200'));
const SIZE = { sections: 20, chunks: 600, scenes: 600 };
const EXPECTED = { REEL: 1, SECTION: SIZE.sections, CHUNK: SIZE.chunks, VISUAL_SCENE: SIZE.scenes };
const TOTAL = Object.values(EXPECTED).reduce((a, b) => a + b, 0);
const password = process.env.PAPER_STREAM_PASSWORD;
if (!password) throw new Error('PAPER_STREAM_PASSWORD missing');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-stream-'));
const collection = `paper_stream_${Date.now().toString(36)}`;
const env = { QDRANT_URL: 'http://127.0.0.1:32791', DATABASE_URL: `postgresql://paper:${password}@127.0.0.1:32790/reel_indexing?schema=public`, COLLECTION: collection, WORKDIR: work, ARTIFACTS: path.join(work, 'artifacts') };
const AMQP = `amqp://paper:${password}@127.0.0.1:32792`;

function quantile(v, q) { if (!v.length) return null; const s = [...v].sort((a, b) => a - b), i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }

function startWorker(label, logFile) {
  const child = spawn(process.execPath, [path.join(__dirname, 'worker.cjs')], { env: { ...process.env, ...env, AMQP_URL: AMQP }, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  child.stdout.on('data', (d) => { for (const l of String(d).split('\n')) if (l.startsWith('{')) { lines.push(l); fs.appendFileSync(logFile, `${label} ${l}\n`); } });
  child.stderr.on('data', (d) => fs.appendFileSync(logFile, `${label} stderr ${String(d).slice(0, 400).replace(/\n/g, ' ')}\n`));
  const ready = new Promise((res, rej) => { const t = setInterval(() => { if (lines.some((l) => l.includes('"ready"'))) { clearInterval(t); res(); } if (child.exitCode !== null) { clearInterval(t); rej(new Error(`${label} exited`)); } }, 50); });
  return { child, lines, ready, label };
}
// A replacement worker that dies at start-up (for example while Qdrant is not ready) is restarted, as the production restart policy would; restarts are counted.
async function startSupervised(label, logFile) {
  let restarts = 0; const fatals = [];
  for (;;) {
    const w = startWorker(label, logFile);
    try { await w.ready; w.restarts = restarts; w.fatals = fatals; return w; }
    catch { restarts++; fatals.push(...w.lines.map((l) => JSON.parse(l)).filter((e) => e.event === 'fatal').map((e) => e.message)); if (restarts > 60) throw new Error(`${label} never became ready`); await sleep(500); }
  }
}
const events = (w, name) => w.flatMap((x) => x.lines).map((l) => JSON.parse(l)).filter((e) => e.event === name);

async function waitQdrant() { for (let i = 0; i < 300; i++) { try { const r = await fetch('http://127.0.0.1:32791/readyz'); if (r.ok) return; } catch {} await sleep(100); } throw new Error('qdrant not ready'); }

async function main() {
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(logsDir, { recursive: true }); fs.mkdirSync(env.ARTIFACTS, { recursive: true });
  const ctx = L.connect(env);
  // the database is disposable and ours (loopback port 32790): start every run from empty tables so the parity audit sees only this run
  if (new URL(env.DATABASE_URL).port !== '32790') throw new Error('refusing to truncate a database that is not the isolated stack');
  await ctx.prisma.$executeRawUnsafe('TRUNCATE "ReelDocument","ReelSection","ReelChunk","ReelVisualScene","VectorProjection","VectorProjectionTask","VectorReelState","VectorCollectionState","IndexingAttempt" CASCADE');
  // the Qdrant is ours too: drop every collection (and with it its aliases) left by an earlier run, then create this run's
  for (const c of (await (await fetch('http://127.0.0.1:32791/collections')).json()).result.collections) await fetch(`http://127.0.0.1:32791/collections/${c.name}`, { method: 'DELETE' });
  await ctx.store.initialize();
  const conn = await amqp.connect(AMQP); const ch = await conn.createChannel(); await ch.assertQueue('index-jobs', { durable: false });
  const trialsFile = path.join(out, 'trials.jsonl');
  const done = new Set(fs.existsSync(trialsFile) ? fs.readFileSync(trialsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
  const publish = (msg) => ch.sendToQueue('index-jobs', Buffer.from(JSON.stringify(msg)));

  async function runTrial(scenario, n) {
    const id = `${scenario}-${n}`; if (done.has(id)) return;
    const logFile = path.join(logsDir, `${id}.log`); fs.writeFileSync(logFile, '');
    await ch.purgeQueue('index-jobs');
    const reelId = crypto.randomUUID(), attemptId = crypto.randomUUID();
    const msg = { reelId, attemptId, jobId: crypto.randomUUID(), ...SIZE };
    const probe = { probes: 0, absent: 0, active: 0, unstable: 0, stagedSeen: 0, violations: [], errors: 0 };
    let probing = true;
    const prober = (async () => { while (probing) { const t0 = Date.now(); try { const o = await L.observe(ctx, reelId, EXPECTED); probe.probes++; probe[o.state]++; if (o.stagedPoints) probe.stagedSeen++; for (const v of o.violations) probe.violations.push({ t: Date.now(), v }); if (!probe.firstActiveAt && o.state === 'active') probe.firstActiveAt = Date.now(); } catch { probe.errors++; } await sleep(Math.max(0, probeMs - (Date.now() - t0))); } })();
    const workers = [];
    const rec = { id, scenario, trial: n, reelId, points: TOTAL, probeMs, startedAt: new Date().toISOString() };
    const settle = async (timeoutMs = 120000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const o = await L.observe(ctx, reelId, EXPECTED).catch(() => ({ state: 'error', violations: [] }));
        const pending = await ctx.prisma.vectorProjectionTask.count({ where: { reelId, completedAt: null } });
        if (o.state === 'active' && !o.violations.length && !pending) return { settled: true, at: Date.now() };
        await sleep(100);
      }
      return { settled: false, at: Date.now() };
    };
    const partial = async (timeoutMs = 60000) => { // poll Qdrant until some, but not all, of this reel's points exist
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const c = (await ctx.store.request(`/collections/${collection}/points/count`, 'POST', { exact: true, filter: { must: [{ key: 'reelId', match: { value: reelId } }] } })).count;
        if (c > 0 && c < TOTAL) return c;
        if (c >= TOTAL) return null;
        await sleep(8);
      }
      return null;
    };
    try {
      const a = await startSupervised('A', logFile); workers.push(a);
      if (scenario === 'baseline') {
        rec.tPublish = Date.now(); publish(msg);
        const s = await settle(); rec.settled = s.settled; rec.timeToSearchableMs = (probe.firstActiveAt || s.at) - rec.tPublish;
      } else if (scenario === 'kill') {
        rec.tPublish = Date.now(); publish(msg);
        const c = await partial(); rec.partialPointsAtKill = c; rec.midJob = c !== null;
        a.child.kill('SIGKILL'); rec.tFault = Date.now(); await sleep(50);
        const b = await startSupervised('B', logFile); workers.push(b); rec.replacementRestarts = b.restarts; rec.replacementFatals = [...new Set(b.fatals)];
        const s = await settle(400000); rec.settled = s.settled; rec.recoveryMs = s.at - rec.tFault; rec.redelivered = events(workers, 'job_start').some((e) => e.redelivered);
      } else if (scenario === 'kill_in_persist') {
        rec.tPublish = Date.now(); publish(msg);
        while (!events([a], 'job_start').length) await sleep(2);
        a.child.kill('SIGKILL'); rec.tFault = Date.now();
        rec.killedBeforeAck = !events([a], 'job_deferred').length && !events([a], 'job_done').length;
        await sleep(50);
        const b = await startSupervised('B', logFile); workers.push(b); rec.replacementRestarts = b.restarts; rec.replacementFatals = [...new Set(b.fatals)];
        const s = await settle(400000); rec.settled = s.settled; rec.recoveryMs = s.at - rec.tFault; rec.redelivered = events(workers, 'job_start').some((e) => e.redelivered);
      } else if (scenario === 'duplicate') {
        const b = await startSupervised('B', logFile); workers.push(b); rec.replacementRestarts = b.restarts; rec.replacementFatals = [...new Set(b.fatals)];
        rec.tPublish = Date.now(); publish(msg); publish(msg); publish(msg); rec.deliveries = 3;
        const s = await settle(400000); rec.settled = s.settled; rec.timeToSearchableMs = s.at - rec.tPublish; await sleep(3000);
        rec.completions = events(workers, 'completeIndexing').length;
        rec.activeProjections = await ctx.prisma.vectorProjection.count({ where: { reelId, revoked: false } });
        rec.jobsStarted = events(workers, 'job_start').length;
        rec.projectionRows = (await ctx.prisma.vectorProjection.findMany({ where: { reelId }, select: { generation: true, publicationPhase: true, revoked: true, readyAt: true }, orderBy: { generation: 'asc' } })).map((p) => ({ generation: String(p.generation), phase: p.publicationPhase, revoked: p.revoked, ready: !!p.readyAt }));
        rec.taskRows = (await ctx.prisma.vectorProjectionTask.findMany({ where: { reelId }, select: { operation: true, attempts: true, lastError: true, completedAt: true } })).map((t) => ({ op: t.operation, attempts: t.attempts, done: !!t.completedAt, lastError: t.lastError }));
      } else if (scenario === 'qdrant_restart') {
        rec.tPublish = Date.now(); publish(msg);
        const c = await partial(); rec.partialPointsAtRestart = c; rec.midJob = c !== null;
        rec.tFault = Date.now(); execFileSync('docker', ['restart', 'paper-stream-qdrant'], { stdio: 'ignore' }); await waitQdrant();
        const s = await settle(400000); rec.settled = s.settled; rec.recoveryMs = s.at - rec.tFault;
      } else if (scenario === 'control') {
        publish(msg); const s = await settle(); rec.settled = s.settled; rec.detections = {};
        const row = await ctx.prisma.vectorProjection.findFirst({ where: { reelId, revoked: false } });
        const ids = (await require('../../scripts/ops/reel-qdrant-audit.cjs').sqlIdentities(ctx.prisma, row)).map((i) => L.vectorPointId(i.kind, reelId, attemptId, row.generation.toString(), i.id));
        // 1: drop one point of the active attempt (a half-built index); 2: add a point of the active (attempt, generation) with no SQL row
        await ctx.store.request(`/collections/${collection}/points/delete?wait=true`, 'POST', { points: [ids[0]] });
        rec.detections.missingPoint = (await L.observe(ctx, reelId, EXPECTED)).violations;
        const orphan = crypto.randomUUID();
        await ctx.store.request(`/collections/${collection}/points?wait=true`, 'PUT', { points: [{ id: orphan, vector: L.vector(), payload: { kind: 'CHUNK', reelId, indexAttemptId: attemptId, projectionGeneration: row.generation.toString(), manifestHash: row.manifestHash } }] });
        rec.detections.orphanPoint = (await L.observe(ctx, reelId, EXPECTED)).violations;
        await ctx.store.request(`/collections/${collection}/points/delete?wait=true`, 'POST', { points: [orphan] });
        await ctx.prisma.reelChunk.updateMany({ where: { reelId, indexAttemptId: attemptId }, data: { isActive: false } });
        rec.detections.partialTables = (await L.observe(ctx, reelId, EXPECTED)).violations;
        rec.controlDetected = Object.values(rec.detections).every((v) => v.length > 0);
      }
    } catch (e) { rec.error = String(e.message).slice(0, 200); }
    probing = false; await prober;
    for (const w of workers) if (w.child.exitCode === null) w.child.kill('SIGKILL');
    rec.probe = { probes: probe.probes, absent: probe.absent, active: probe.active, unstable: probe.unstable, errors: probe.errors, probesSeeingStagedPointsBeforeActivation: probe.stagedSeen, violations: probe.violations.length, violationKinds: [...new Set(probe.violations.map((x) => x.v))] };
    if (scenario !== 'control') {
      const stale = await staleReady(ctx.prisma, ctx.store); const orphans = await orphanReport(ctx.prisma, ctx.store);
      rec.parity = { staleCount: stale.staleCount, readyRecords: stale.readyRecords, orphanPoints: orphans.orphanPoints, divergence: stale.staleCount + orphans.orphanPoints };
    }
    rec.finishedAt = new Date().toISOString();
    fs.appendFileSync(trialsFile, `${JSON.stringify(rec)}\n`); done.add(id);
    console.log(JSON.stringify({ id, settled: rec.settled, midJob: rec.midJob, recoveryMs: rec.recoveryMs, probes: rec.probe.probes, violations: rec.probe.violations, divergence: rec.parity?.divergence, error: rec.error }));
  }

  for (const sc of scenarios) for (let n = 1; n <= (sc === 'control' ? 1 : trials); n++) await runTrial(sc, n);
  await ctx.store.request(`/collections/${collection}`, 'DELETE').catch(() => {});
  await ctx.prisma.$disconnect(); await conn.close(); fs.rmSync(work, { recursive: true, force: true });
  process.exit(0);
}
module.exports = { quantile };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
