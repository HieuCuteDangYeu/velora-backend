'use strict';
// Runs a batch of playback sessions and appends one JSON line per session to <out>/sessions-<kind>.jsonl.gz-ready files.
//   node run_sessions.cjs --bucket ~/hls-test-bucket --citations citations.json --out <dir> --kind seek|start|abr [--concurrency 6] [--limit N]
// kinds:
//   seek   every citation x segment length x profile x mode (exact = what the app does, segstart = the hypothetical) x repeat
//   start  every video x segment length x profile x repeat: time from tap to the first frame at position 0
//   abr    HD videos x profile x (from start, from a citation) x (auto, lowest, highest): 60 s windows at the lane's own segment length
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./server.cjs');
const { launch, runSession } = require('./session.cjs');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : a), []));
const bucket = args.bucket.replace(/^~/, process.env.HOME);
const citations = JSON.parse(fs.readFileSync(args.citations, 'utf8'));
const profiles = JSON.parse(fs.readFileSync(path.join(__dirname, 'profiles.json'), 'utf8')).profiles;
const packaging = fs.readFileSync(path.join(bucket, 'hls', 'packaging.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const pk = new Map(packaging.map((r) => [`${r.video}|${r.segmentSeconds}`, r]));
const LANE_SEG = { short: 2, long: 4 };
const SEGS = args.segs ? args.segs.split(',').map(Number) : [1, 2, 4, 6];
const PROFILE_NAMES = args.profiles ? args.profiles.split(',') : Object.keys(profiles);
const concurrency = Number(args.concurrency || 6);
// start policy: 'first' = hls.js default, starts on the first rendition the master lists (the highest; AVPlayer does the same);
// 'low' = starts on the lowest rendition and adapts upward, which is how ExoPlayer behaved on the emulator (validate.cjs)
const VARIANTS = (args.variants || 'first,low').split(',');

function profileFor(name, kind, seek) {
  const p = profiles[name];
  return { name, steps: kind === 'abr' || !seek || !p.seekSteps ? p.steps : p.seekSteps };
}

function jobs() {
  const out = [];
  const rep = Number(args.repeats || 1);
  if (args.kind === 'seek') {
    for (const vr of VARIANTS) for (const seg of SEGS) for (const pr of PROFILE_NAMES) for (const mode of ['exact', 'segstart']) for (let r = 0; r < (mode === 'exact' ? rep + 1 : rep); r++) for (const c of citations.citations) {
      out.push({ id: `seek|${c.id}|seg${seg}|${pr}|${mode}|r${r}|${vr}`, kind: 'seek', cit: c, seg, pr, mode, rep: r, vr });
    }
  } else if (args.kind === 'start') {
    for (const vr of VARIANTS) for (const seg of SEGS) for (const pr of PROFILE_NAMES) for (let r = 0; r < rep + 1; r++) for (const v of citations.videos) out.push({ id: `start|${v.video}|seg${seg}|${pr}|r${r}|${vr}`, kind: 'start', video: v, seg, pr, rep: r, vr });
  } else if (args.kind === 'abr') {
    const firstCit = new Map();
    for (const c of citations.citations) if (!firstCit.has(c.video)) firstCit.set(c.video, c);
    const buffers = (args.buffers || 'default').split(',');
    for (const buf of buffers) for (const pr of PROFILE_NAMES) for (const from of ['start', 'citation']) for (const level of ['auto', 'auto_low', 'lowest', 'highest']) for (const v of citations.videos.filter((x) => x.hd)) {
      const c = firstCit.get(v.video);
      if (from === 'citation' && !c) continue;
      out.push({ id: `abr|${v.video}|${pr}|${from}|${level}|${buf}`, kind: 'abr', video: v, seg: LANE_SEG[v.lane], pr, from, level, buf, cit: c });
    }
  } else throw new Error('--kind seek|start|abr');
  // A fixed shuffle spreads any slow drift of the machine evenly over the conditions that are compared (mulberry32, seed 20261216).
  let a = 20261216 >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = out.length - 1; i > 0; i--) { const k = Math.floor(rnd() * (i + 1)); [out[i], out[k]] = [out[k], out[i]]; }
  return out;
}

function specFor(j, nLevels) {
  const src = `/media/seg${j.seg}/${j.kind === 'seek' ? j.cit.video : j.video.video}/master.m3u8`;
  const base = { src, level: 'auto', fixedLevelIndex: 0, hlsConfig: j.vr === 'low' ? { startLevel: 0 } : {} };
  if (j.kind === 'seek') {
    const delayMs = j.pr === 'step' ? profiles.step.seekAtMs : 240;
    return { ...base, seek: { target: j.cit.startSec, mode: j.mode, delayMs }, stopAfterSeekFrameMs: 300, maxMs: 60000, sampleMs: 250 };
  }
  if (j.kind === 'start') return { ...base, stopAfterFirstFrameMs: 300, maxMs: 60000, sampleMs: 250 };
  // 'app12' is the app's own forward buffer (REEL_BUFFER_OPTIONS preferredForwardBufferDuration 12 s); hls.js defaults to 30 s
  const spec = { ...base, level: j.level === 'auto_low' ? 'auto' : j.level, fixedLevelIndex: j.level === 'lowest' ? 0 : nLevels - 1, maxMs: 60000, sampleMs: 250,
    hlsConfig: { ...(j.level === 'auto_low' ? { startLevel: 0 } : {}), ...(j.buf === 'app12' ? { maxBufferLength: 12, maxMaxBufferLength: 12 } : {}) } };
  if (j.from === 'citation') {
    const maxStart = Math.max(0, j.video.packagedSeconds - 61);
    spec.seek = { target: Math.min(j.cit.startSec, maxStart), mode: 'exact', delayMs: 240 };
  }
  return spec;
}

(async () => {
  fs.mkdirSync(args.out, { recursive: true });
  const file = path.join(args.out, `sessions-${args.kind}.jsonl`);
  const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.error).map((r) => r.id) : []);
  let todo = jobs().filter((j) => !done.has(j.id));
  const missing = [...new Set(todo.map((j) => `${j.kind === 'seek' ? j.cit.video : j.video.video}|${j.seg}`).filter((k) => !pk.has(k)))];
  if (missing.length) throw new Error(`not packaged yet: ${missing.slice(0, 5).join(', ')} (${missing.length} in all)`);
  if (args.limit) todo = todo.slice(0, Number(args.limit));
  console.log(`${args.kind}: ${todo.length} sessions to run (${done.size} already done), concurrency ${concurrency}`);
  const srv = await startServer({ mediaRoot: path.join(bucket, 'hls') });
  const base = `http://127.0.0.1:${srv.port}`;
  const BATCH = Number(args.batch || 200); // a fresh browser per batch: one long-lived headless Chrome died after roughly 1,400 sessions
  let finished = 0, retried = 0, dropped = 0, relaunches = 0;
  const t0 = Date.now();
  const runOne = async (j, holder) => {
    const videoKey = j.kind === 'seek' ? j.cit.video : j.video.video;
    const row = pk.get(`${videoKey}|${j.seg}`);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!holder.browser || !holder.browser.isConnected()) {
        if (!holder.launching) holder.launching = launch().then((b) => { holder.browser = b; relaunches++; holder.launching = null; });
        await holder.launching;
      }
      try {
        const res = await runSession(holder.browser, base, specFor(j, row.variants.length), profileFor(j.pr, j.kind, j.kind === 'seek'));
        const { id, kind, seg, pr, mode, rep, from, level, buf, vr } = j;
        fs.appendFileSync(file, JSON.stringify({ id, kind, seg, profile: pr, mode, rep, from, level, buffer: buf, variant: vr, video: videoKey, lane: (j.cit || j.video).lane, citation: j.cit && j.cit.id, packaged: { files: row.files, variants: row.variants.length }, ...res }) + '\n');
        return;
      } catch (e) {
        retried++;
        if (!holder.browser.isConnected()) await new Promise((r) => setTimeout(r, 500));
      }
    }
    dropped++; // not written: a rerun picks it up again
  };
  for (let from0 = 0; from0 < todo.length; from0 += BATCH) {
    const batch = todo.slice(from0, from0 + BATCH);
    const holder = { browser: await launch(), launching: null };
    let next = 0;
    const worker = async () => { while (next < batch.length) { await runOne(batch[next++], holder); if (++finished % 50 === 0) console.log(`${finished}/${todo.length} ${(((Date.now() - t0) / 1000) | 0)}s retried=${retried} dropped=${dropped} relaunches=${relaunches}`); } };
    await Promise.all(Array.from({ length: concurrency }, worker));
    await holder.browser.close().catch(() => {});
  }
  await srv.close();
  console.log('done', ((Date.now() - t0) / 1000).toFixed(0), 's', `retried=${retried} dropped=${dropped} relaunches=${relaunches}`);
})();
