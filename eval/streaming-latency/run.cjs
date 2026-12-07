#!/usr/bin/env node
'use strict';
/**
 * Live experiment `streaming-latency`: how time-to-first-token (TTFT), prefill speed and decode speed of the
 * local answer model grow with the amount of evidence text in the prompt.
 *
 * Target: the same Ollama host production's ai-service uses (laptop, gemma4:e2b-it-qat, NUM_PARALLEL=1),
 * called DIRECTLY at OLLAMA_URL, so no homelab, gateway, Langfuse or production config is involved. The request mirrors
 * apps/ai-service/src/infrastructure/adapters/ollama-text.client.ts: stream, think:false, temperature 0.1, no num_ctx
 * (the loaded 4,096-token window is kept; passing another size would reload the model and disturb live traffic).
 *
 * Context = real reference-caption text of DEV videos only (English `detail` questions), centred on the gold interval,
 * cut to a word budget. Held-out videos are not used. Sizes are in words; the real token count comes from the model
 * (`prompt_eval_count`) and is what the summary reports.
 *
 * Cold (default): the request id in the system prompt is unique per run AND per item, so Ollama's prompt cache cannot help.
 * `--warm`: each prompt is sent once unrecorded and then measured, i.e. the cost of re-sending evidence the host just saw
 * (a repeated chat turn about the same reel). Results go to goal `streaming-latency-warm`.
 *
 *   node eval/streaming-latency/run.cjs [--warm] [--url http://127.0.0.1:11434] [--reps 2] [--resume <run dir>] [--limit-videos 9]
 */
const fs = require('node:fs');
const path = require('node:path');
const h = require('../lib/run-harness.cjs');
const { selectSplit, assertVideoLevelSplit } = require('../lib/splits.cjs');
const { clusterStat } = require('../retrieval-scope/analyze.cjs');

const GOAL_COLD = 'streaming-latency';
const GOAL_WARM = 'streaming-latency-warm';
const MODEL = 'gemma4:e2b-it-qat';
const WORD_BUDGETS = [150, 400, 800, 1500, 2200];
const MAX_NEW_TOKENS = 160;
const TEMPERATURE = 0.1;
const SYSTEM = 'You answer questions about a video using only the transcript excerpt provided. If the excerpt does not contain the answer, say so. Be concise.';
const REF_DIR = path.join(h.REPO_ROOT, 'test-data', 'reel-integration', 'diverse', 'reference');
const DATASET = path.join(h.REPO_ROOT, 'eval', 'rag', 'datasets', 'rag-diverse-v1.jsonl');

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  return a;
}

/** Caption words around the gold interval, expanded alternately before/after until the word budget is met. */
function contextAround(segments, gold, wordBudget) {
  const mid = (gold.startSec + gold.endSec) / 2;
  let c = segments.findIndex((s) => s.endSec >= mid);
  if (c < 0) c = segments.length - 1;
  let lo = c, hi = c, words = segments[c].text.split(/\s+/).length;
  while (words < wordBudget && (lo > 0 || hi < segments.length - 1)) {
    if (lo > 0) { lo -= 1; words += segments[lo].text.split(/\s+/).length; }
    if (words < wordBudget && hi < segments.length - 1) { hi += 1; words += segments[hi].text.split(/\s+/).length; }
  }
  return { text: segments.slice(lo, hi + 1).map((s) => s.text).join(' ').split(/\s+/).slice(0, wordBudget).join(' '), words: Math.min(words, wordBudget) };
}

/** One streamed request. TTFT is wall-clock from sending the request to the first non-empty content chunk. */
async function timedChat(url, messages) {
  const t0 = performance.now();
  const res = await fetch(`${url}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, stream: true, think: false, messages, options: { temperature: TEMPERATURE, num_predict: MAX_NEW_TOKENS } }),
  });
  if (!res.ok || !res.body) throw new Error(`ollama ${res.status}`);
  const dec = new TextDecoder();
  let buf = '', first = null, text = '', final = null, chunks = 0;
  for await (const part of res.body) {
    buf += dec.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.error) throw new Error(j.error);
      const c = j.message && j.message.content;
      if (c) { if (first === null) first = performance.now() - t0; text += c; chunks += 1; }
      if (j.done) final = j;
    }
  }
  if (!final || first === null) throw new Error('stream ended without output');
  const total = performance.now() - t0;
  const ns = (x) => x / 1e6;
  return {
    ttftMs: first, totalMs: total, streamMs: total - first, chunks, chars: text.length,
    promptTokens: final.prompt_eval_count, outputTokens: final.eval_count,
    prefillMs: ns(final.prompt_eval_duration), decodeMs: ns(final.eval_duration), loadMs: ns(final.load_duration || 0),
    prefillTokPerSec: final.prompt_eval_count / (final.prompt_eval_duration / 1e9),
    decodeTokPerSec: final.eval_count / (final.eval_duration / 1e9),
  };
}

const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : NaN; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };

function summarize(items, { boot, seed }) {
  const rows = items.map((x) => x.result);
  const out = { byWordBudget: {} };
  for (const wb of WORD_BUDGETS) {
    const sub = rows.filter((r) => r.wordBudget === wb);
    if (!sub.length) continue;
    const m = (f) => { const s = clusterStat(sub, f, { boot, seed }); return { mean: round(s.value), ci95: [round(s.lo), round(s.hi)] }; };
    out.byWordBudget[wb] = {
      n: sub.length, videos: new Set(sub.map((r) => r.video)).size,
      promptTokensMedian: median(sub.map((r) => r.promptTokens)),
      ttftMs: { ...m((r) => r.ttftMs), median: round(median(sub.map((r) => r.ttftMs))), p95: round(pct(sub.map((r) => r.ttftMs), 0.95)), max: round(Math.max(...sub.map((r) => r.ttftMs))) },
      prefillTokPerSec: m((r) => r.prefillTokPerSec),
      decodeTokPerSec: m((r) => r.decodeTokPerSec),
      outputTokensMedian: median(sub.map((r) => r.outputTokens)),
      streamMsMean: m((r) => r.streamMs),
      loadMsMax: round(Math.max(...sub.map((r) => r.loadMs))),
    };
  }
  // Least-squares slope of TTFT on prompt tokens over all requests: ms per extra prompt token.
  const xs = rows.map((r) => r.promptTokens), ys = rows.map((r) => r.ttftMs);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  out.ttftVsPromptTokens = { requests: rows.length, msPerPromptToken: round(slope, 3), interceptMs: round(my - slope * mx) };
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = args.url || process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
  const reps = Number(args.reps || 2);
  const boot = 5000, seed = 20261207;
  const warm = Boolean(args.warm);

  const rows = fs.readFileSync(DATASET, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  assertVideoLevelSplit(rows);
  const dev = selectSplit(rows, 'dev').filter((r) => r.type === 'detail' && r.questionLanguage === 'en' && r.status === 'REVIEWED');
  const firstPerVideo = new Map();
  for (const r of dev) if (!firstPerVideo.has(r.fixtureId)) firstPerVideo.set(r.fixtureId, r);
  const questions = [...firstPerVideo.values()].sort((a, b) => a.fixtureId.localeCompare(b.fixtureId)).slice(0, Number(args['limit-videos'] || 99));

  // Ollama must be reachable and the model resident; version goes into the manifest.
  const ver = await (await fetch(`${url}/api/version`)).json();
  const ps = await (await fetch(`${url}/api/ps`)).json();
  const resident = (ps.models || []).find((m) => m.name === MODEL);
  if (!resident) throw new Error(`${MODEL} is not loaded on ${url}; refusing to load another model on the production model host`);
  const tags = await (await fetch(`${url}/api/tags`)).json();
  const digest = (tags.models.find((m) => m.name === MODEL) || {}).digest;

  const items = [];
  const notPlanned = [];
  for (const q of questions) {
    const ref = JSON.parse(fs.readFileSync(path.join(REF_DIR, `${q.fixtureId.replace(/^diverse-/, '')}.json`), 'utf8'));
    const transcriptWords = ref.referenceSegments.reduce((n, g) => n + g.text.split(/\s+/).length, 0);
    for (const wb of WORD_BUDGETS) for (let rep = 1; rep <= reps; rep += 1) {
      // A video whose captions are shorter than the budget cannot fill it; that cell is not planned (counted in `notPlanned`).
      if (transcriptWords < wb) { notPlanned.push(`${q.fixtureId}|w${wb}|r${rep}`); continue; }
      items.push({ id: `${q.fixtureId}|w${wb}|r${rep}`, q, ref, wordBudget: wb, rep });
    }
  }
  // Repetitions in separate passes, so identical prompts are never back to back.
  items.sort((a, b) => a.rep - b.rep || a.id.localeCompare(b.id));

  const run = h.openRun({
    goal: warm ? GOAL_WARM : GOAL_COLD,
    resumeDir: args.resume,
    flags: { warm, url: url.replace(/\/\/[^/@]*@/, '//'), reps, wordBudgets: WORD_BUDGETS, maxNewTokens: MAX_NEW_TOKENS, temperature: TEMPERATURE, think: false, stream: true, split: 'dev', questionType: 'detail', language: 'en', videos: questions.length },
    models: { answer: MODEL, digest, ollamaVersion: ver.version, residentContextLength: resident.context_length },
    prompts: { ...h.hashFiles(['eval/streaming-latency/run.cjs']), systemPromptSha: h.sha256(SYSTEM).slice(0, 16) },
    dataset: { ...h.describeDataset(DATASET, { version: 'rag-diverse-v1 dev, en detail, first per video' }), captionDir: path.relative(h.REPO_ROOT, REF_DIR) },
  });

  const stats = await run.runItems(items, async (it) => {
    const ctx = contextAround(it.ref.referenceSegments, it.q.gold, it.wordBudget);
    const messages = [
      // A per-item id first, so Ollama's prompt-prefix cache cannot make a repeat look faster than a cold prefill.
      { role: 'system', content: `Request ${h.itemKey(`${path.basename(run.dir)}|${it.id}`)}. ${SYSTEM}` },
      { role: 'user', content: `Transcript excerpt:\n${ctx.text}\n\nQuestion: ${it.q.question}` },
    ];
    const startedAt = new Date().toISOString();
    if (warm) await timedChat(url, messages); // priming call, not recorded
    const r = await timedChat(url, messages);
    if (r.promptTokens < ctx.words) throw new Error(`prompt only ${r.promptTokens} tokens: cache hit or truncation, not recording`);
    return { video: it.q.fixtureId, questionId: it.q.id, wordBudget: it.wordBudget, rep: it.rep, contextWords: ctx.words, startedAt, warm, ...r };
  }, { onProgress: ({ finished, todo }) => { if (finished % 10 === 0 || finished === todo) process.stderr.write(`${finished}/${todo}\n`); } });

  const status = run.finish(items.map((i) => i.id));
  const done = run.readItems().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const summary = { status: status.status, notPlannedBecauseTranscriptTooShort: notPlanned.length, requestsPlanned: items.length, requestsDone: done.length, ...stats, ...summarize(done, { boot, seed }) };
  fs.writeFileSync(path.join(run.dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(run.dir);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { contextAround, summarize };
