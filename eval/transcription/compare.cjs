#!/usr/bin/env node
/* Transcription provider comparison on the audio the pipeline really sends (Opus 32 kbps in Ogg, 300 s segments).
 *
 *   prepare   (laptop)   node compare.cjs prepare --videos <dir with videos.json> --out <dir> [--n 20] [--seconds 300] [--seed 5]
 *                        cuts N segments from the CC BY talks with the same ffmpeg flags as the media worker, writes manifest.json
 *   run       (homelab)  node - run --dir <segments dir> [--variants groq,cf,cf-vad,cf-nocond] [--repeats 2] [--seed 5]   (piped into the ai-service container)
 *                        one request at a time, variants interleaved per segment; credentials come from that container's environment and are never printed;
 *                        prints one JSON line per request
 *   summarize (laptop)   node compare.cjs summarize --results <results.jsonl> --out <dir>
 *
 * Variants: groq = production request (whisper-large-v3-turbo, verbose_json, word + segment times, temperature 0);
 *           cf = @cf/openai/whisper-large-v3-turbo with the model defaults; cf-vad = vad_filter true;
 *           cf-nocond = condition_on_previous_text false; cf-vad-nocond = both. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const CF_MODEL = '@cf/openai/whisper-large-v3-turbo';

// ---- pure helpers (tested in compare.test.cjs) -------------------------------------------------------------------------------------------
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle(list, rand) { const a = [...list]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function quantile(values, q) { const s = [...values].sort((a, b) => a - b); if (!s.length) return null; const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }
function wilson(k, n, z = 1.96) { if (!n) return [null, null]; const p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d; return [Math.max(0, c - h), Math.min(1, c + h)]; }
function tokens(text) { return String(text || '').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').split(/\s+/u).filter(Boolean); }
// word error rate of `hyp` against `ref` (both token arrays); null when the reference is too short to mean anything
function wer(ref, hyp) {
  if (ref.length < 20) return null;
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j += 1) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[hyp.length] / ref.length;
}
function longestRun(tokenList) { let best = 0, run = 0; for (let i = 0; i < tokenList.length; i += 1) { run = i && tokenList[i] === tokenList[i - 1] ? run + 1 : 1; best = Math.max(best, run); } return best; }
function boot(values, stat, seed = 5, b = 5000) { if (values.length < 2) return [null, null]; const r = rng(seed), out = []; for (let k = 0; k < b; k += 1) out.push(stat(values.map(() => values[Math.floor(r() * values.length)]))); out.sort((x, y) => x - y); return [out[Math.floor(0.025 * b)], out[Math.floor(0.975 * b) - 1]]; }
module.exports = { rng, shuffle, quantile, wilson, tokens, wer, longestRun, boot };

// ---- prepare ----------------------------------------------------------------------------------------------------------------------------
function prepare() {
  const videos = path.resolve(arg('videos')), out = path.resolve(arg('out')), n = Number(arg('n', '20')), seconds = Number(arg('seconds', '300')), rand = rng(Number(arg('seed', '5')));
  const talks = JSON.parse(fs.readFileSync(path.join(videos, 'videos.json'), 'utf8')).filter((v) => v.group === 'long');
  fs.mkdirSync(out, { recursive: true });
  const manifest = [];
  for (let i = 0; i < n; i += 1) {
    const talk = talks[i % talks.length];
    const room = Math.max(0, talk.durationSeconds - seconds - 10);
    const start = Math.round(room * (0.05 + 0.9 * rand()));
    const file = `seg_${String(i).padStart(3, '0')}_${talk.guid.slice(0, 8)}_${start}.ogg`;
    const r = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-ss', String(start), '-t', String(seconds), '-i', path.join(videos, talk.localFile), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-af', 'highpass=f=80,lowpass=f=8000,loudnorm', '-c:a', 'libopus', '-b:a', '32k', '-application', 'audio', '-f', 'ogg', path.join(out, file)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`ffmpeg failed for ${file}: ${String(r.stderr).slice(-300)}`);
    const bytes = fs.readFileSync(path.join(out, file));
    manifest.push({ file, talk: talk.guid, conference: talk.conference, startSeconds: start, seconds, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(`${manifest.length} segments, ${(manifest.reduce((a, m) => a + m.bytes, 0) / 1e6).toFixed(1)} MB, median ${Math.round(quantile(manifest.map((m) => m.bytes), 0.5) / 1000)} KB`);
}

// ---- run (inside the ai-service container) ----------------------------------------------------------------------------------------------
const VARIANTS = {
  groq: { provider: 'groq' },
  cf: { provider: 'cf', extra: {} },
  'cf-vad': { provider: 'cf', extra: { vad_filter: true } },
  'cf-nocond': { provider: 'cf', extra: { condition_on_previous_text: false } },
  'cf-vad-nocond': { provider: 'cf', extra: { vad_filter: true, condition_on_previous_text: false } },
};
const causeOf = (e) => (e && e.cause && (e.cause.code || e.cause.message)) || '';
async function request(variant, buffer, file, state) {
  const v = VARIANTS[variant], controller = new AbortController(), timer = setTimeout(() => controller.abort(), 180000), t0 = Date.now();
  try {
    let res;
    if (v.provider === 'groq') {
      const keys = (process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY || '').split(',').map((k) => k.trim()).filter(Boolean);
      if (!keys.length) throw new Error('no Groq key in the environment');
      const key = keys[state.groq++ % keys.length], form = new FormData();
      form.append('file', new Blob([buffer], { type: 'audio/ogg' }), file);
      form.append('model', process.env.AI_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo');
      form.append('response_format', 'verbose_json'); form.append('temperature', '0');
      form.append('timestamp_granularities[]', 'word'); form.append('timestamp_granularities[]', 'segment');
      res = await fetch(`${(process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '')}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: controller.signal });
    } else {
      const acct = process.env.CLOUDFLARE_ACCOUNT_ID, token = process.env.CLOUDFLARE_API_TOKEN;
      if (!acct || !token) throw new Error('no Cloudflare credentials in the environment');
      res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/${CF_MODEL}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ audio: buffer.toString('base64'), task: 'transcribe', ...v.extra }), signal: controller.signal });
    }
    const raw = await res.text(), ms = Date.now() - t0;
    if (!res.ok) return { ok: false, ms, status: res.status, error: raw.replace(/\s+/g, ' ').slice(0, 200) };
    const body = JSON.parse(raw), r = v.provider === 'groq' ? body : body.result;
    if (!r || body.success === false) return { ok: false, ms, status: res.status, error: JSON.stringify(body.errors || 'no result').slice(0, 200) };
    const words = v.provider === 'groq' ? (r.words || []) : (r.segments || []).flatMap((s) => s.words || []);
    const lang = v.provider === 'groq' ? r.language : r.transcription_info && r.transcription_info.language;
    return { ok: true, ms, status: res.status, text: r.text || '', words: words.length, timedWords: words.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end)).length, language: lang || null, lastEnd: words.length ? words[words.length - 1].end : null };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, status: 0, error: controller.signal.aborted ? 'timeout after 180000ms' : `${e.message}${causeOf(e) ? `: ${causeOf(e)}` : ''}`.slice(0, 200) };
  } finally { clearTimeout(timer); }
}
async function run() {
  const dir = arg('dir'), variants = arg('variants', 'groq,cf,cf-vad,cf-nocond').split(','), repeats = Number(arg('repeats', '2')), rand = rng(Number(arg('seed', '5')));
  for (const v of variants) if (!VARIANTS[v]) throw new Error(`unknown variant ${v}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')), state = { groq: 0 };
  for (const seg of manifest) {
    const buffer = fs.readFileSync(path.join(dir, seg.file));
    for (let rep = 0; rep < repeats; rep += 1) {
      for (const variant of shuffle(variants, rand)) {
        const r = await request(variant, buffer, seg.file, state);
        process.stdout.write(`${JSON.stringify({ file: seg.file, talk: seg.talk, variant, repeat: rep, at: new Date().toISOString(), ...r })}\n`);
        await new Promise((x) => setTimeout(x, 1000));
      }
    }
  }
}

// ---- summarize --------------------------------------------------------------------------------------------------------------------------
function summarize() {
  const rows = fs.readFileSync(arg('results'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)), out = path.resolve(arg('out'));
  fs.mkdirSync(out, { recursive: true });
  const variants = [...new Set(rows.map((r) => r.variant))], f = (x, d = 1) => (x === null || x === undefined ? '' : Number(x.toFixed(d)));
  const refText = new Map(); // first successful groq transcript per segment = the reference for agreement
  for (const r of rows) if (r.variant === 'groq' && r.ok && !refText.has(r.file)) refText.set(r.file, tokens(r.text));
  const table = variants.map((variant) => {
    const rs = rows.filter((r) => r.variant === variant), ok = rs.filter((r) => r.ok), [lo, hi] = wilson(ok.length, rs.length);
    const lat = ok.map((r) => r.ms / 1000), allLat = rs.map((r) => r.ms / 1000);
    const agree = ok.map((r) => (variant === 'groq' ? null : wer(refText.get(r.file) || [], tokens(r.text)))).filter((x) => x !== null);
    const self = []; // agreement between the two repeats of the same segment and variant
    for (const file of new Set(ok.map((r) => r.file))) { const reps = ok.filter((r) => r.file === file); if (reps.length > 1) { const w = wer(tokens(reps[0].text), tokens(reps[1].text)); if (w !== null) self.push(w); } }
    const errors = {}; for (const r of rs.filter((x) => !x.ok)) { const k = `${r.status || 'network'}: ${String(r.error).slice(0, 60)}`; errors[k] = (errors[k] || 0) + 1; }
    return { variant, requests: rs.length, ok: ok.length, success_rate: f(ok.length / rs.length, 3), wilson_lo: f(lo, 3), wilson_hi: f(hi, 3),
      latency_p50_s: f(quantile(lat, 0.5)), latency_p50_ci: boot(lat, (v) => quantile(v, 0.5)).map((x) => f(x)).join('-'), latency_p95_s: f(quantile(lat, 0.95)), latency_max_s: f(lat.length ? Math.max(...lat) : null),
      latency_all_attempts_p50_s: f(quantile(allLat, 0.5)),
      timed_words_share: f(ok.length ? ok.filter((r) => r.words > 0 && r.timedWords === r.words).length / ok.length : null, 3), median_words: f(quantile(ok.map((r) => r.words), 0.5), 0),
      median_wer_vs_groq: f(quantile(agree, 0.5), 3), p90_wer_vs_groq: f(quantile(agree, 0.9), 3), median_wer_between_repeats: f(quantile(self, 0.5), 3),
      longest_repeated_token_run_max: Math.max(0, ...ok.map((r) => longestRun(tokens(r.text)))), failures: JSON.stringify(errors) };
  });
  const cols = Object.keys(table[0]);
  fs.writeFileSync(path.join(out, 'table_transcription_providers.csv'), `${[cols.join(','), ...table.map((r) => cols.map((c) => (String(r[c]).includes(',') ? `"${String(r[c]).replace(/"/g, '""')}"` : r[c])).join(','))].join('\n')}\n`);
  console.log(table.map((r) => `${r.variant.padEnd(14)} ok ${r.ok}/${r.requests} (${r.wilson_lo}-${r.wilson_hi})  p50 ${r.latency_p50_s}s [${r.latency_p50_ci}] p95 ${r.latency_p95_s}s  timed ${r.timed_words_share}  wer-vs-groq ${r.median_wer_vs_groq}  repeat-wer ${r.median_wer_between_repeats}  ${r.failures}`).join('\n'));
}

if (require.main === module || process.argv[1] === '-' || !process.argv[1]) {
  const mode = process.argv[2];
  const go = { prepare, run, summarize }[mode];
  if (!go) { console.error('usage: compare.cjs prepare|run|summarize ...'); process.exit(2); }
  Promise.resolve(go()).catch((e) => { console.error(String(e.message).slice(0, 300)); process.exit(1); });
}
