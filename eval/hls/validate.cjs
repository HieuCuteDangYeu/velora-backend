'use strict';
// Validates the hls.js proxy against the real player: the same citations are opened three ways and the time from the
// tap to the first frame at the cited moment is compared.
//   exoplayer      Media3 ExoPlayer 1.8.0 (the version inside the app's expo-video) in android-validator/, on an Android
//                  emulator, tapped with a real touch event (adb input tap), network shaped by shaper.cjs
//   chrome_shaper  hls.js in headless Chrome through the same shaper.cjs, no DevTools throttling
//   chrome_cdp     hls.js in headless Chrome with DevTools throttling at the same rate and latency (what the main runs use)
//   node validate.cjs --bucket ~/hls-test-bucket --citations citations.json --out <run>/validation --serial emulator-5554
//        [--count 20] [--kbps 3000] [--rtt 100] [--reps 2]
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { startServer } = require('./server.cjs');
const { startShaper } = require('./shaper.cjs');
const { launch, runSession } = require('./session.cjs');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : a), []));
const bucket = args.bucket.replace(/^~/, process.env.HOME);
const serial = args.serial || 'emulator-5554';
const kbps = Number(args.kbps || 3000), rtt = Number(args.rtt || 100), reps = Number(args.reps || 2), count = Number(args.count || 20);
const adb = (...a) => execFileSync('adb', ['-s', serial, ...a], { encoding: 'utf8', timeout: 60000 });
const LANE_SEG = { short: 2, long: 4 };
const SEG_LIST = args.segs ? String(args.segs).split(',').map(Number) : null; // default: each citation at its lane's production segment length

function pick(cits) {
  // 10 per lane, deterministic: the first by id among citations whose cited moment is not the very start (a seek to 0 tests nothing)
  const by = (lane) => cits.filter((c) => c.lane === lane && c.startSec > 0).sort((a, b) => a.id.localeCompare(b.id)).slice(0, count / 2);
  return [...by('short'), ...by('long')];
}

(async () => {
  fs.mkdirSync(args.out, { recursive: true });
  const cits = pick(JSON.parse(fs.readFileSync(args.citations, 'utf8')).citations);
  const origin = await startServer({ mediaRoot: path.join(bucket, 'hls') });
  const shaper = await startShaper({ originPort: origin.port, kbps, rttMs: rtt });
  const browser = await launch();
  const outs = Object.fromEntries(['exoplayer', 'chrome_shaper', 'chrome_cdp', 'chrome_shaper_low'].map((n) => [n, path.join(args.out, `${n}.jsonl`)]));
  // resume: a (rep, citation, seg) row counts as done only when all four arms have it
  const doneKeys = (f) => new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return `${r.rep}|${r.citation}|${r.seg}`; }) : []);
  const sets = Object.values(outs).map(doneKeys);
  const done = new Set([...sets[0]].filter((k) => sets.every((x) => x.has(k))));
  Object.values(outs).forEach((f) => { // drop rows of a half-finished unit so each arm holds the same rows
    if (!fs.existsSync(f)) return;
    const keep = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).filter((l) => { const r = JSON.parse(l); return done.has(`${r.rep}|${r.citation}|${r.seg}`); });
    fs.writeFileSync(f, keep.map((l) => l + '\n').join(''));
  });
  const emit = (arm, row) => fs.appendFileSync(outs[arm], JSON.stringify(row) + '\n');
  const emitSeg = () => {};

  // Android side: install, open, read log lines
  adb('install', '-r', path.join(__dirname, 'android-validator/app/build/outputs/apk/debug/app-debug.apk'));
  adb('shell', 'am', 'start', '-n', 'velora.hlsval/.MainActivity');
  const size = /(\d+)x(\d+)/.exec(adb('shell', 'wm', 'size'));
  const tapX = Math.round(Number(size[1]) / 2), tapY = Number(size[2]) - 110;
  adb('logcat', '-c');
  const lines = [];
  const lc = spawn('adb', ['-s', serial, 'logcat', '-v', 'raw', '-s', 'HLSVAL:I'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let buf = '';
  lc.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) { try { lines.push(JSON.parse(l.trim())); } catch (_) {} } });
  const waitFor = async (pred, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const hit = lines.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 50)); } return null; };

  const profileShaped = { name: 'shaper', steps: [{ atMs: 0, kbps: null, rttMs: 0 }] };
  const profileCdp = { name: 'c', steps: [{ atMs: 0, kbps, rttMs: rtt }] };
  for (let rep = 0; rep < reps; rep++) {
    for (const [c, seg] of cits.flatMap((x) => (SEG_LIST || [LANE_SEG[x.lane]]).map((g) => [x, g]))) {
      if (done.has(`${rep}|${c.id}|${seg}`)) continue;
      const rel = `/media/seg${seg}/${c.video}/master.m3u8`;
      // ExoPlayer on the emulator, a real tap
      lines.length = 0;
      const logFrom = shaper.log.length;
      adb('shell', 'am', 'start', '-n', 'velora.hlsval/.MainActivity', '--es', 'url', `http://10.0.2.2:${shaper.port}${rel}`, '--el', 'targetMs', String(Math.round(c.startSec * 1000)), '--es', 'id', c.id);
      await waitFor((l) => l.type === 'armed' && l.cit === c.id, 5000);
      await new Promise((r) => setTimeout(r, 800));
      adb('shell', 'input', 'tap', String(tapX), String(tapY));
      if (!(await waitFor((l) => l.type === 'tap' && l.cit === c.id, 2500))) adb('shell', 'input', 'tap', String(tapX), String(tapY)); // the first touch can land while the activity is still being brought to the front
      const frame = await waitFor((l) => l.type === 'firstFrameAtTarget' && l.cit === c.id, 45000);
      await waitFor((l) => l.type === 'done' && l.cit === c.id, 3000);
      const frames = lines.filter((l) => l.type === 'frame' && l.cit === c.id).map((l) => Math.round(l.posMs));
      const requests = shaper.log.slice(logFrom).map((r) => ({ url: r.url.replace(/^\/media\//, ''), bytes: r.bytes }));
      emit('exoplayer', { requests, citation: c.id, video: c.video, lane: c.lane, seg, rep, targetSec: c.startSec, tapToFrameMs: frame ? frame.tapToFrameMs : null, seekToFrameMs: frame ? frame.seekToFrameMs : null, seekIssuedMs: frame ? frame.seekIssuedMs : null, firstFramePositionMs: frames.length ? frames[0] : null });
      // hls.js through the same shaper, then hls.js with DevTools throttling
      for (const [arm, base, prof] of [['chrome_shaper', `http://127.0.0.1:${shaper.port}`, profileShaped], ['chrome_cdp', `http://127.0.0.1:${origin.port}`, profileCdp], ['chrome_shaper_low', `http://127.0.0.1:${shaper.port}`, profileShaped]]) {
        const spec = { src: rel, level: 'auto', fixedLevelIndex: 0, ...(arm.endsWith('_low') ? { hlsConfig: { startLevel: 0 } } : {}), seek: { target: c.startSec, mode: 'exact', delayMs: 240 }, stopAfterSeekFrameMs: 300, maxMs: 60000, sampleMs: 250 };
        let r;
        try { r = await runSession(browser, base, spec, prof); } catch (e) { r = { page: {} }; }
        const p = r.page || {};
        emit(arm, { citation: c.id, video: c.video, lane: c.lane, seg, rep, targetSec: c.startSec, tapToFrameMs: p.firstFrameAt ?? null, seekToFrameMs: p.firstFrameAt != null ? p.firstFrameAt - p.seekIssuedAt : null, seekIssuedMs: p.seekIssuedAt ?? null, ptsMs: p.firstFrameMedia != null ? p.firstFrameMedia * 1000 : null });
      }
      emitSeg(); process.stdout.write('.');
    }
  }
  console.log('\nvalidation done');
  lc.kill();
  await browser.close();
  await shaper.close();
  await origin.close();
})();
