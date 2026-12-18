#!/usr/bin/env node
/* Freshness and consistency on the live pipeline, one reel at a time, through the real upload API.
 *   VELORA_TEST_EMAIL=... VELORA_TEST_PASSWORD=... node eval/streaming/freshness.cjs --videos <dir with videos.json> --out <results dir> --logs <dir outside repo> [--groups shortLane,short,long] [--limit N]
 * Every timestamp comes from a database row written by the pipeline (content-service Reel, OutboxEvent; reel-indexing IndexingAttempt,
 * AudioSegmentCheckpoint, LangGraphCheckpointWrite, VectorProjection), read afterwards with read-only SQL over ssh. The client clock is used
 * only for the upload and for status polling. While a reel indexes, one psql session `\watch`es the reader-visible state every 200 ms
 * (the four isActive tables and the ready VectorProjection) and the stream is judged afterwards. Reels are PRIVATE and titled "[paper-test] ...".
 * Resumable: finished reels are skipped; an in-flight reel is resumed from inflight.json. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = arg('base-url', 'https://velora-app.me');
const HOST = arg('ssh', 'velora-homelab');
const CONTENT = { container: 'microservices-boilerplate-postgres-1', db: 'content-service' };
const INDEXING = { container: 'microservices-boilerplate-reel-indexing-postgres-1', db: 'reel_indexing' };
const TABLES = ['ReelDocument', 'ReelSection', 'ReelChunk', 'ReelVisualScene'];
const TITLE_PREFIX = '[paper-test]';

// appName tags the session so it can be found and terminated: killing the local ssh does NOT end the remote psql (2026-12-11: 78 leaked
// `\watch` sessions filled the 100 connection slots of the production indexing database).
const remote = (target, appName = 'paper-sql') => `export PATH=$PATH:/usr/local/bin; docker exec -i ${target.container} sh -c 'PGAPPNAME=${appName} PGOPTIONS="-c default_transaction_read_only=on" psql -U "$POSTGRES_USER" -d ${target.db} -At -F "|"'`;
function sql(target, text) { return execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, remote(target)], { encoding: 'utf8', input: text, timeout: 120000 }); }
const jsonRows = (target, query) => sql(target, `select row_to_json(t) from (${query}) t;`).split('\n').filter(Boolean).map((l) => JSON.parse(l));
// DB timestamps are UTC; clock_timestamp()::text carries a '+00' suffix, row_to_json does not
const utc = (s) => (s ? Date.parse(`${String(s).replace(' ', 'T').replace(/[+-]\d\d(:?\d\d)?$/, '')}Z`) : null);

// ---- API ----
let cookie = '';
async function login() {
  // 2026-12-18 (Goal 13A): a 429 from the login limiter used to be retried once a second by the status poll, which kept the limiter full for
  // 17 minutes; now a 429 waits for the retryAfterSeconds the gateway gives, then tries again.
  for (let attempt = 0; ; attempt += 1) {
    const r = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.VELORA_TEST_EMAIL, password: process.env.VELORA_TEST_PASSWORD }) });
    if (r.status === 429 && attempt < 10) { const body = await r.json().catch(() => ({})); await sleep(((Number(body.retryAfterSeconds) || 30) + 2) * 1000); continue; }
    if (!r.ok) throw new Error(`login ${r.status}`);
    cookie = r.headers.getSetCookie().map((c) => c.split(';', 1)[0]).join('; ');
    return;
  }
}
async function api(route, options = {}, retry = true) {
  const r = await fetch(`${BASE}${route}`, { ...options, headers: { ...(options.headers || {}), Cookie: cookie } });
  if (r.status === 401 && retry) { await login(); return api(route, options, false); }
  const text = await r.text();
  if (!r.ok) throw new Error(`${options.method || 'GET'} ${route} ${r.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

// ---- consistency probe: one psql session, `\watch 0.2` on the reader-visible state of this reel ----
function startProbe(reelId, logFile) {
  const parts = TABLES.map((t) => `select '${t}' k, "indexAttemptId" a, count(*)::text n from "${t}" where "reelId"='${reelId}' and "isActive" group by 2`);
  const q = `select 'tick' k, clock_timestamp()::text a, '0' n union all ${parts.join(' union all ')} union all select 'proj', "indexAttemptId" || ':' || "generation"::text, "pointCount"::text from "VectorProjection" where "reelId"='${reelId}' and not revoked and "readyAt" is not null`;
  const appName = `paper-probe-${reelId.slice(0, 8)}`;
  const child = spawn('ssh', ['-o', 'BatchMode=yes', HOST, remote(INDEXING, appName)], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.write(`${q}\n\\watch i=0.2 c=72000\n`);
  const out = fs.createWriteStream(logFile); child.stdout.pipe(out);
  return {
    child,
    stop: async () => {
      child.kill('SIGTERM'); await sleep(500); out.end();
      // end the remote session explicitly, then prove no probe session is left
      sql(INDEXING, `select pg_terminate_backend(pid) from pg_stat_activity where application_name='${appName}';`);
      await sleep(1500);
      const left = Number(sql(INDEXING, `select count(*) from pg_stat_activity where application_name like 'paper-probe-%';`).trim());
      if (left > 0) throw new Error(`probe sessions still open on the indexing database: ${left}`);
    },
  };
}
// Judge a probe stream. Each tick is one statement-level snapshot. Final counts (last tick with an active attempt) define "complete".
// Qdrant-side probe (qdrant-probe.cjs) inside the indexer container: reads Qdrant first, then PostgreSQL. It is copied to the
// container's /tmp (gone at the next recreate) and stops when its stdin closes.
const QPROBE_SRC = fs.readFileSync(path.join(__dirname, 'qdrant-probe.cjs'), 'utf8');
const INDEXER = 'microservices-boilerplate-reel-indexing-service-1';
function startQdrantProbe(reelId, logFile, maxMinutes) {
  const file = `/tmp/qp-${reelId.slice(0, 8)}.cjs`; const dock = 'export PATH=$PATH:/usr/local/bin:/opt/homebrew/bin; docker exec -i';
  execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, `${dock} ${INDEXER} sh -c 'cat > ${file}'`], { input: QPROBE_SRC, timeout: 60000 });
  const child = spawn('ssh', ['-o', 'BatchMode=yes', HOST, `${dock} -e NODE_PATH=/usr/src/app/node_modules ${INDEXER} node ${file} ${reelId} ${maxMinutes} 1000`], { stdio: ['pipe', 'pipe', 'ignore'] });
  const out = fs.createWriteStream(logFile); child.stdout.pipe(out);
  return {
    stop: async () => {
      child.stdin.end(); await Promise.race([new Promise((r) => child.on('close', r)), sleep(15000)]); child.kill('SIGTERM'); await sleep(300); out.end();
      try { execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, `${dock} ${INDEXER} rm -f ${file}`], { timeout: 30000 }); } catch { /* best effort */ }
    },
  };
}
function judgeQdrantProbe(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const summary = [...lines].reverse().find((l) => l.summary)?.summary || null;
  return { summary, changes: lines.filter((l) => l.groups).length, badStates: lines.filter((l) => l.bad && l.bad.length).length };
}
function judgeProbe(file) {
  const ticks = []; let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const p = line.split('|'); if (p.length !== 3) continue;
    if (p[0] === 'tick') { cur = { t: utc(p[1]), active: {}, proj: [] }; ticks.push(cur); }
    else if (cur && p[0] === 'proj') cur.proj.push(p[1]);
    else if (cur && TABLES.includes(p[0])) (cur.active[p[0]] ||= []).push([p[1], Number(p[2])]);
  }
  const finalTick = [...ticks].reverse().find((t) => Object.keys(t.active).length);
  const finalCounts = finalTick ? Object.fromEntries(TABLES.map((t) => [t, (finalTick.active[t] || []).reduce((a, [, n]) => a + n, 0)])) : null;
  const violations = []; let firstActive = null; let activeTicks = 0, absentTicks = 0;
  for (const tk of ticks) {
    const attempts = new Set(Object.values(tk.active).flat().map(([a]) => a));
    if (!attempts.size) { absentTicks++; continue; }
    activeTicks++; firstActive ??= tk.t;
    if (attempts.size > 1) violations.push({ t: tk.t, v: 'mixes_attempts' });
    for (const t of TABLES) { const n = (tk.active[t] || []).reduce((a, [, c]) => a + c, 0); if (finalCounts && n !== finalCounts[t]) violations.push({ t: tk.t, v: `partial_${t}_${n}_of_${finalCounts[t]}` }); }
    if (!tk.proj.some((p) => p.startsWith([...attempts][0]))) violations.push({ t: tk.t, v: 'active_without_ready_projection' });
  }
  return { probes: ticks.length, activeTicks, absentTicks, violations: violations.length, violationKinds: [...new Set(violations.map((v) => v.v))], firstActiveAtMs: firstActive, finalCounts, intervalMsMedian: ticks.length > 2 ? [...ticks.slice(1).map((t, i) => t.t - ticks[i].t)].sort((a, b) => a - b)[Math.floor((ticks.length - 1) / 2)] : null };
}

// ---- stage timestamps from the pipeline's own rows ----
function stageRows(reelId) {
  const [reel] = jsonRows(CONTENT, `select id, "createdAt", "processingStartedAt", "processingCompletedAt", "indexCompletedAt", "mediaStatus", "indexStatus", status, "indexAttemptId", "mediaAttemptId", "sourceDurationMs", "outputDurationMs", "processingStage" from "Reel" where id='${reelId}'`);
  const outbox = jsonRows(CONTENT, `select "eventType", "createdAt", "nextAttemptAt", "publishedAt", "attemptCount" from "OutboxEvent" where "aggregateId"='${reelId}' order by "createdAt"`);
  const attempts = jsonRows(INDEXING, `select "indexAttemptId", "createdAt", "updatedAt", status, stage, "extractedMetadata"->>'metadataDegraded' as degraded, left("extractedMetadata"->>'metadataDegradedReason', 160) as degraded_reason, left("lastError", 160) as last_error from "IndexingAttempt" where "reelId"='${reelId}' order by "createdAt"`);
  const attempt = reel.indexAttemptId;
  const audio = jsonRows(INDEXING, `select min("createdAt") first_created, max("updatedAt") last_updated, count(*) segments from "AudioSegmentCheckpoint" where "indexAttemptId"='${attempt}'`)[0];
  const writes = jsonRows(INDEXING, `select channel, min("createdAt") at from "LangGraphCheckpointWrite" where "threadId" like '%${attempt}%' and channel like 'branch:to:%' group by channel order by 2`);
  const proj = jsonRows(INDEXING, `select generation::text, "createdAt", "readyAt", "publicationPhase", "pointCount", revoked from "VectorProjection" where "reelId"='${reelId}' order by "createdAt"`);
  const counts = jsonRows(INDEXING, TABLES.map((t) => `select '${t}' tbl, count(*) filter (where "isActive") active, count(*) total from "${t}" where "reelId"='${reelId}' and "indexAttemptId"='${attempt}'`).join(' union all '));
  return { reel, outbox, attempts, audio, writes, proj, counts };
}
function stages(rows, uploadStartedMs, createdAtMs) {
  const w = Object.fromEntries(rows.writes.map((x) => [x.channel.replace('branch:to:', ''), utc(x.at)]));
  const proj = rows.proj.filter((p) => !p.revoked && p.readyAt).sort((a, b) => utc(b.readyAt) - utc(a.readyAt))[0];
  const ts = {
    reelCreated: utc(rows.reel.createdAt), mediaStarted: utc(rows.reel.processingStartedAt), playable: utc(rows.reel.processingCompletedAt),
    indexStarted: utc(rows.attempts.find((a) => a.indexAttemptId === rows.reel.indexAttemptId)?.createdAt),
    transcribed: w.validate_transcript ?? null, framesDescribed: w.evidence_ready_join ?? null, embedded: w.embedding_quality_gate ?? null,
    persisted: w.persisted_candidate_integrity_gate ?? null, projected: proj ? utc(proj.readyAt) : null, indexCompleted: utc(rows.reel.indexCompletedAt),
  };
  return ts;
}

async function main() {
  const videosDir = arg('videos'), out = arg('out'), logs = arg('logs');
  if (!videosDir || !out || !logs || !process.env.VELORA_TEST_EMAIL || !process.env.VELORA_TEST_PASSWORD) throw new Error('--videos --out --logs and VELORA_TEST_EMAIL/PASSWORD are required');
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(logs, { recursive: true });
  const groups = arg('groups', 'shortLane,short,long').split(',');
  const videos = JSON.parse(fs.readFileSync(path.join(videosDir, 'videos.json'), 'utf8')).filter((v) => groups.includes(v.group))
    .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group)).slice(0, Number(arg('limit', '1000')));
  const resultsFile = path.join(out, 'freshness.jsonl'), inflightFile = path.join(out, 'inflight.json');
  const done = new Set(fs.existsSync(resultsFile) ? fs.readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).guid) : []);
  await login();
  // the gateway allows 20 publishes per user per hour (content_publish_user): never create faster than one per MIN_GAP_S
  const MIN_GAP_S = Number(arg('min-gap-s', '190')); let lastCreate = 0;
  for (const v of videos) {
    if (done.has(v.guid)) continue;
    const inflight = fs.existsSync(inflightFile) ? JSON.parse(fs.readFileSync(inflightFile, 'utf8')) : null;
    const rec = inflight && inflight.guid === v.guid ? inflight : { guid: v.guid, group: v.group, title: v.title, durationSeconds: v.durationSeconds, startedAt: new Date().toISOString() };
    const log = path.join(logs, `${v.group}-${v.guid.slice(0, 8)}`);
    try {
      if (!rec.reelId) {
        const wait = lastCreate + MIN_GAP_S * 1000 - Date.now(); if (wait > 0) await sleep(wait);
        const file = path.join(videosDir, v.localFile); const size = fs.statSync(file).size;
        const presign = await api('/media/upload-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileType: 'video/mp4', purpose: 'reel' }) });
        rec.uploadStartLocal = Date.now();
        const put = await fetch(presign.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) }, body: fs.createReadStream(file), duplex: 'half' });
        if (!put.ok) throw new Error(`PUT ${put.status}`);
        rec.uploadDoneLocal = Date.now(); rec.bytes = size;
        const created = await api('/content/reels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mediaKey: presign.key, title: `${TITLE_PREFIX} ${v.group} ${v.guid.slice(0, 8)}`, description: `paper-test freshness run; source ${v.page}`, tags: ['paper-test'], visibility: 'private', clientObservedDurationMs: Math.round(v.durationSeconds * 1000) }) });
        rec.reelId = created.id; rec.createdReturnedLocal = Date.now(); lastCreate = Date.now(); rec.mediaKey = presign.key;
        fs.writeFileSync(inflightFile, JSON.stringify(rec));
      }
      const probe = startProbe(rec.reelId, `${log}.probe.txt`);
      const qprobe = startQdrantProbe(rec.reelId, `${log}.qprobe.txt`, v.group === 'long' ? 240 : 90);
      const deadline = Date.now() + (v.group === 'long' ? 4 * 3600e3 : 90 * 60e3); let last;
      for (;;) {
        last = await api(`/content/reels/${rec.reelId}/status`).catch(() => null);
        if (last?.mediaStatus === 'COMPLETED' && !rec.apiMediaSeenLocal) rec.apiMediaSeenLocal = Date.now();
        if (last?.status === 'COMPLETED' && last?.mediaStatus === 'COMPLETED' && last?.indexStatus === 'COMPLETED') { rec.apiIndexSeenLocal = Date.now(); break; }
        if (last && (last.status === 'FAILED' || last.mediaStatus === 'FAILED' || last.indexStatus === 'FAILED')) { rec.failed = { stage: last.stage, message: String(last.message || '').slice(0, 200) }; break; }
        if (Date.now() > deadline) { rec.timedOut = true; break; }
        await sleep(1000);
      }
      await sleep(3000); await probe.stop(); await qprobe.stop();
      const rows = stageRows(rec.reelId); fs.writeFileSync(`${log}.rows.json`, JSON.stringify(rows, null, 1));
      rec.timestamps = stages(rows, rec.uploadStartLocal, null); rec.probe = judgeProbe(`${log}.probe.txt`); rec.qdrantProbe = judgeQdrantProbe(`${log}.qprobe.txt`);
      rec.metadataDegradedAttempts = rows.attempts.filter((a) => a.degraded === 'true').length;
      rec.counts = rows.counts; rec.attemptsSeen = rows.attempts.length; rec.warnings = rows.attempts.filter((a) => a.status !== 'COMPLETED').map((a) => a.status);
      rec.finishedAt = new Date().toISOString();
      fs.appendFileSync(resultsFile, `${JSON.stringify(rec)}\n`); fs.rmSync(inflightFile, { force: true }); done.add(v.guid);
      console.log(JSON.stringify({ guid: v.guid.slice(0, 8), group: v.group, s: v.durationSeconds, ok: !rec.failed && !rec.timedOut, probes: rec.probe.probes, violations: rec.probe.violations, qprobes: rec.qdrantProbe.summary?.probes, qviolations: rec.qdrantProbe.summary?.violations, degraded: rec.metadataDegradedAttempts, attempts: rec.attemptsSeen }));
    } catch (e) { rec.error = String(e.message).slice(0, 300); fs.writeFileSync(inflightFile, JSON.stringify(rec)); console.error(`stopped on ${v.guid.slice(0, 8)}: ${rec.error}`); process.exit(2); }
  }
}
module.exports = { judgeProbe, judgeQdrantProbe, utc, stages, TITLE_PREFIX };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
