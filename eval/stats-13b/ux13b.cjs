#!/usr/bin/env node
'use strict';
/**
 * Goal 13B step 4: what a user experiences, measured as a client of the production chat path the phone app uses
 * (REST login, a fresh bot conversation per question with the reel shared, Socket.IO `send_message`, `bot_token` stream,
 * final `new_message`).
 *
 *   node eval/stats-13b/ux13b.cjs plan --out <plan.json>
 *       Draws the questions (seed 20261218) from the 174 answerable and 60 unanswerable new cases: 100 answerable + 20 unanswerable at
 *       concurrency 1, then 30 more answerable at concurrency 2. The plan holds the question text, so it stays outside git.
 *   node eval/stats-13b/ux13b.cjs run --plan <plan.json> --out <raw dir> [--base-url https://velora-app.me] [--limit N]
 *       Resumable. One JSON line per question in <raw dir>/results.jsonl (timings, citations as reel and seconds, flags; the
 *       answer text goes to <raw dir>/answers.jsonl, which stays outside git). Host load is sampled to <raw dir>/load.jsonl.
 *
 * Credentials are read from libs/common/src/constants/seed.constants.ts at run time (the seeding file's admin account, as for the
 * Goal 13A uploads) or from VELORA_TEST_EMAIL / VELORA_TEST_PASSWORD; they are never printed or written.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const REPO = path.resolve(__dirname, '../..');
const ANSWERS = path.join(REPO, '.benchmarks/dataset-v2/answer-v3/held_out.json');
const REEL_MAP = path.join(REPO, '.benchmarks/dataset-v2/reel-map-v3.json');
const TIMING = path.join(REPO, '.benchmarks/dataset-v2/timing-flagged.json');
const SEED = 20261218;
const BOT_USER_ID = process.env.BOT_USER_ID || 'b6ddf921-c87c-4f68-8d71-f1b1fd33f3e7';
const REFUSAL = /\b(?:cannot|can't|could not|couldn't|unable to|not enough|insufficient|no relevant|không thể|chưa đủ|không có thông tin|không tìm thấy)\b|I can only help with Velora|hasn.t been shared/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffled(list, seed) { const r = mulberry32(seed); const a = list.slice(); for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) { a._.push(argv[i]); continue; }
    const n = argv[i + 1];
    if (n && !n.startsWith('--')) { a[argv[i].slice(2)] = n; i += 1; } else a[argv[i].slice(2)] = true;
  }
  return a;
}

function credentials() {
  if (process.env.VELORA_TEST_EMAIL && process.env.VELORA_TEST_PASSWORD) return { email: process.env.VELORA_TEST_EMAIL, password: process.env.VELORA_TEST_PASSWORD };
  const src = fs.readFileSync(path.join(REPO, 'libs/common/src/constants/seed.constants.ts'), 'utf8');
  const grab = (name) => new RegExp(`${name}\\s*=\\s*['"\`]([^'"\`]+)['"\`]`).exec(src)?.[1];
  const email = grab('DEFAULT_ADMIN_EMAIL'); const password = grab('DEFAULT_ADMIN_PASSWORD');
  if (!email || !password) throw new Error('no credentials: set VELORA_TEST_EMAIL and VELORA_TEST_PASSWORD');
  return { email, password };
}

function loadCases() {
  const rows = JSON.parse(fs.readFileSync(ANSWERS, 'utf8'));
  const map = JSON.parse(fs.readFileSync(REEL_MAP, 'utf8')).entries;
  const reelOf = (yt) => { const done = (map[`diverse-${yt}`] || []).filter((e) => e.success); return done.length ? done[done.length - 1].reelId : null; };
  const timing = fs.existsSync(TIMING) ? JSON.parse(fs.readFileSync(TIMING, 'utf8')) : { ids: [], all_flagged: [] };
  return rows.map((r) => ({
    caseId: r.id, answerType: r.metadata.answerType, bucket: r.metadata.bucket, youtubeId: r.metadata.youtubeId, reelId: reelOf(r.metadata.youtubeId),
    question: r.input.question, answerable: r.metadata.answerType !== 'ABSTENTION',
    goldStartSec: r.metadata.referenceStartSec ?? null, goldEndSec: r.metadata.referenceEndSec ?? null,
    boundaryFlagged: timing.ids.includes(r.id), anyFlagged: timing.all_flagged.includes(r.id),
  }));
}

function cmdPlan(args) {
  const cases = loadCases().filter((c) => c.reelId);
  const answerable = shuffled(cases.filter((c) => c.answerable), SEED);
  const unanswerable = shuffled(cases.filter((c) => !c.answerable), SEED + 1);
  const first = shuffled([...answerable.slice(0, 100), ...unanswerable.slice(0, 20)], SEED + 2).map((c) => ({ ...c, phase: 'c1' }));
  const second = answerable.slice(100, 130).map((c) => ({ ...c, phase: 'c2' }));
  fs.writeFileSync(args.out, JSON.stringify({ seed: SEED, createdAt: new Date().toISOString(), counts: { c1_answerable: 100, c1_unanswerable: 20, c2_answerable: 30 }, items: [...first, ...second] }), { mode: 0o600 });
  console.log(JSON.stringify({ planned: first.length + second.length, answerableInPool: answerable.length, unanswerableInPool: unanswerable.length }));
}

// ---------------------------------------------------------------------------------------------------------------- run

class Session {
  constructor(base) { this.base = base; this.cookie = ''; this.token = null; this.inflight = null; this.loggedAt = 0; }
  async login() {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const { email, password } = credentials();
      for (let attempt = 0; ; attempt += 1) {
        const r = await fetch(`${this.base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
        if (r.status === 429 && attempt < 10) { const b = await r.json().catch(() => ({})); await sleep(((Number(b.retryAfterSeconds) || 30) + 2) * 1000); continue; }
        if (!r.ok) throw new Error(`login ${r.status}`);
        const jar = r.headers.getSetCookie().map((c) => c.split(';', 1)[0]);
        const access = jar.find((c) => c.startsWith('access_token='));
        this.cookie = jar.join('; ');
        this.token = access ? decodeURIComponent(access.slice('access_token='.length)) : null;
        this.loggedAt = Date.now();
        await r.arrayBuffer();
        return;
      }
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }
  async api(method, route, body, retry = true, abortMs = 0) {
    const r = await fetch(`${this.base}${route}`, { method, headers: { 'Content-Type': 'application/json', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined, ...(abortMs ? { signal: AbortSignal.timeout(abortMs) } : {}) });
    if (r.status === 401 && retry) { await this.login(); return this.api(method, route, body, false, abortMs); }
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${route} ${r.status}: ${text.slice(0, 160)}`);
    return text ? JSON.parse(text) : {};
  }
}

const citationsOf = (m) => { const l = m?.metadata?.citations ?? m?.citations; return Array.isArray(l) ? l : []; };
const span = (c) => { const s = c?.startTime ?? c?.startSec; const e = c?.endTime ?? c?.endSec; return typeof s === 'number' && typeof e === 'number' ? { s, e } : null; };

/** One question as a fresh conversation. Times are ms since the `send_message` emit. */
async function ask(session, io, wsBase, item, timeoutMs) {
  const out = { caseId: item.caseId, phase: item.phase, answerable: item.answerable, answerType: item.answerType, reelId: item.reelId, startedAt: new Date().toISOString() };
  let socket;
  try {
    // About half of new conversations hash to shard rs1; while that shard is offline the create hangs and fails (504), so abort early and retry.
    // Creation time is not part of any measured latency (all times start at the send_message emit).
    let conv = null;
    for (let attempt = 1; attempt <= 14 && !conv?.id; attempt += 1) {
      out.createAttempts = attempt;
      try {
        conv = await session.api('POST', '/conversations', { participantIds: [BOT_USER_ID], type: 'GROUP', isGroup: true, name: `UX 13B ${item.caseId.slice(-4)}` }, true, 9000);
      } catch (err) {
        if (attempt === 14 || !/504|abort|timeout|fetch failed|rs1/i.test(String(err.message || err))) throw err;
      }
    }
    if (!conv?.id) throw new Error('no conversation id');
    out.conversationId = conv.id;
    await session.api('POST', `/content/reels/${item.reelId}/share`, { conversationId: conv.id, sharedWithUserId: BOT_USER_ID });
    if (!session.token) await session.login();
    socket = io(wsBase, { transports: ['websocket'], path: '/socket.io', forceNew: true, auth: { token: session.token } });
    await new Promise((res, rej) => { socket.once('connect', res); socket.once('connect_error', rej); setTimeout(() => rej(new Error('socket connect timeout')), 15000); });
    const st = { synced: 0, first: 0, final: 0, tokens: 0, text: '', message: null, failure: null };
    let finish; const done = new Promise((r) => { finish = r; });
    socket.on('message_synced', (m) => { if (!st.synced && m.conversationId === conv.id) st.synced = performance.now(); });
    socket.on('bot_token', (m) => { if (m.conversationId !== conv.id) return; if (!st.first) st.first = performance.now(); st.tokens += 1; st.text += m.token ?? ''; });
    socket.on('new_message', (m) => { if (m.conversationId === conv.id && m.senderId === BOT_USER_ID && !st.final) { st.final = performance.now(); st.message = m; finish('final'); } });
    socket.on('bot_reply_failed', (m) => { if ((!m.conversationId || m.conversationId === conv.id) && !st.final) { st.final = performance.now(); st.failure = m; finish('failed'); } });
    socket.emit('join_conversation', conv.id);
    await sleep(1500);
    const sent = performance.now();
    socket.emit('send_message', { conversationId: conv.id, clientMessageId: `ux13b-${item.caseId.slice(-4)}-${crypto.randomUUID()}`, type: 'text', content: item.question });
    const outcome = await Promise.race([done, sleep(timeoutMs).then(() => 'timeout')]);
    const rel = (t) => (t ? Math.round(t - sent) : null);
    const cites = citationsOf(st.message).map((c) => ({ reelId: c.reelId ?? null, ...(span(c) ?? { s: null, e: null }) }));
    const answer = typeof st.message?.content === 'string' ? st.message.content : st.text;
    out.outcome = outcome; out.ackMs = rel(st.synced); out.firstTokenMs = rel(st.first); out.finalMs = outcome === 'final' ? rel(st.final) : null;
    // a citation reaches the client inside the final message, so its time is the final time (no separate citation event exists)
    out.firstCitationMs = cites.length ? out.finalMs : null;
    out.streamedTokens = st.tokens; out.citations = cites; out.citationCount = cites.length; out.answerChars = answer.length;
    out.refusalWording = REFUSAL.test(answer.replace(/[\u2018\u2019]/g, "'")); out.abstained = cites.length === 0 && out.refusalWording;
    out.failure = st.failure ? String(st.failure?.error?.code ?? st.failure?.reason ?? 'failed').slice(0, 80) : null;
    out.messageId = st.message?.id ?? null;
    out.answer = answer;
    // gold overlap of the first citation (PREREG lenient rule: same reel and overlap >= min(5 s, 30% of the gold length); IoU > 0 beside it)
    if (item.answerable && item.goldStartSec != null && cites.length) {
      const c = cites[0]; const g0 = item.goldStartSec; const g1 = item.goldEndSec;
      const inter = c.s == null ? 0 : Math.max(0, Math.min(c.e, g1) - Math.max(c.s, g0));
      const union = c.s == null ? 0 : (c.e - c.s) + (g1 - g0) - inter;
      const sameReel = c.reelId === item.reelId;
      out.firstCitationSameReel = sameReel;
      out.firstCitationOverlapSec = sameReel ? Number(inter.toFixed(3)) : 0;
      out.firstCitationIou = sameReel && union > 0 ? Number((inter / union).toFixed(4)) : 0;
      out.firstCitationLenientHit = sameReel && inter > 0 && inter >= Math.min(5, 0.3 * (g1 - g0));
    }
  } catch (error) { out.error = String(error.message).slice(0, 200); out.outcome = 'error'; }
  finally { try { socket?.close(); } catch { /* closed */ } }
  out.finishedAt = new Date().toISOString();
  return out;
}

function loadSample() {
  const [one] = os.loadavg();
  return new Promise((resolve) => {
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'velora-homelab', 'uptime'], { timeout: 15000 }, (err, stdout) => {
      const m = /load averages?:\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/.exec(stdout || '');
      resolve({ at: new Date().toISOString(), laptopLoad1: Number(one.toFixed(2)), laptopCpus: os.cpus().length, homelabLoad1: m ? Number(m[1]) : null, homelabLoad5: m ? Number(m[2]) : null });
    });
  });
}

async function cmdRun(args) {
  const { io } = require('socket.io-client');
  const base = new URL(args['base-url'] || 'https://velora-app.me').origin;
  const plan = JSON.parse(fs.readFileSync(args.plan, 'utf8'));
  const out = path.resolve(args.out);
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const resultsFile = path.join(out, 'results.jsonl');
  const answersFile = path.join(out, 'answers.jsonl');
  const loadFile = path.join(out, 'load.jsonl');
  const done = new Set(fs.existsSync(resultsFile) ? fs.readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).caseId) : []);
  const items = plan.items.filter((i) => !done.has(i.caseId)).slice(0, args.limit ? Number(args.limit) : undefined);
  const session = new Session(base);
  await session.login();
  const timeoutMs = Number(args['timeout-ms'] ?? 120000);
  const pause = Number(args['pause-ms'] ?? 4000);
  let stop = false;
  const sampler = (async () => { while (!stop) { fs.appendFileSync(loadFile, `${JSON.stringify(await loadSample())}\n`); for (let i = 0; i < 20 && !stop; i += 1) await sleep(1000); } })();
  const record = (r) => {
    const { answer, ...rest } = r;
    fs.appendFileSync(resultsFile, `${JSON.stringify(rest)}\n`);
    fs.appendFileSync(answersFile, `${JSON.stringify({ caseId: r.caseId, answer })}\n`, { mode: 0o600 });
    process.stderr.write(`${rest.phase} ${rest.caseId.slice(-4)} ${rest.outcome} first=${rest.firstTokenMs ?? '-'} final=${rest.finalMs ?? '-'} cites=${rest.citationCount ?? '-'}\n`);
  };
  for (const phase of ['c1', 'c2']) {
    const todo = items.filter((i) => i.phase === phase);
    const width = phase === 'c1' ? 1 : 2;
    let next = 0;
    // a worker takes the next question only when its previous one is finished; with width 2 two questions are always in flight
    await Promise.all(Array.from({ length: width }, async () => {
      while (next < todo.length) {
        const item = todo[next]; next += 1;
        if (Date.now() - session.loggedAt > 10 * 60 * 1000) await session.login();
        record(await ask(session, io, base, item, timeoutMs));
        await sleep(pause);
      }
    }));
  }
  stop = true; await sampler;
  console.log(JSON.stringify({ rows: fs.readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).length }));
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const fn = { plan: cmdPlan, run: cmdRun }[args._[0]];
  if (!fn) { console.error('usage: ux13b.cjs plan|run ...'); process.exit(1); }
  Promise.resolve(fn(args)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { mulberry32, shuffled, loadCases };
