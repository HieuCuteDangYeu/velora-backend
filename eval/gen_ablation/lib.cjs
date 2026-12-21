'use strict';
/** Guards, the production-model environment and the worker client for the generation ablation. */
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const readline = require('node:readline');
const crypto = require('node:crypto');
const { REPO_ROOT, sha256 } = require('../lib/run-harness.cjs');

const BUILD_DIR = path.join(REPO_ROOT, '.gen-ablation-build');
const COMPILED_BASE = path.join(BUILD_DIR, 'apps/ai-service/src');
const WORKER = path.join(REPO_ROOT, 'scripts/ops/rag-coverage-worker.cjs');
// GEN_DATASET_DIR (relative to the repo or absolute) points the replay and the scorer at another held-out folder, for example the Goal 13A cases in .benchmarks/dataset-v2/answer-v3
const DATASET_DIR = process.env.GEN_DATASET_DIR ? path.resolve(REPO_ROOT, process.env.GEN_DATASET_DIR) : path.join(REPO_ROOT, '.benchmarks/rag-remediation-v8-20261027-01/dataset-v8-frame-reviewed-20261027-01');

const git = (args) => cp.execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();

/** Refuses to start unless the freeze holds and the tree is clean (tracked files and untracked files outside the results folder). */
function assertCleanAndFrozen() {
  try { cp.execFileSync('node', ['eval/freeze.cjs', '--check'], { cwd: REPO_ROOT, stdio: 'pipe' }); } catch (e) {
    throw new Error(`node eval/freeze.cjs --check failed; stopping.\n${String(e.stdout ?? '')}${String(e.stderr ?? '')}`);
  }
  const dirty = git(['status', '--porcelain']).split('\n').filter(Boolean).filter((l) => !/^\?\? eval\/results\//.test(l));
  if (dirty.length) throw new Error(`refusing to start with a dirty git tree:\n${dirty.join('\n')}`);
}

/** Compiles apps/ai-service (and libs/common) from this checkout into .gen-ablation-build when the stamp is not this commit. */
function ensureBuild() {
  const commit = git(['rev-parse', 'HEAD']);
  const stamp = path.join(BUILD_DIR, '.commit');
  if (!(fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === commit && fs.existsSync(COMPILED_BASE))) {
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
    const tsconfig = 'eval/gen_ablation/tsconfig.build.json';
    cp.execFileSync('npx', ['tsc', '-p', tsconfig], { cwd: REPO_ROOT, stdio: 'pipe' });
    cp.execFileSync('npx', ['tsc-alias', '-p', tsconfig], { cwd: REPO_ROOT, stdio: 'pipe' });
    fs.writeFileSync(stamp, commit);
  }
  const files = [];
  const visit = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) visit(p); else if (e.name.endsWith('.js')) files.push([path.relative(BUILD_DIR, p), fs.readFileSync(p, 'utf8')]);
  } };
  visit(BUILD_DIR);
  return { commit, fingerprint: sha256(JSON.stringify(files)).slice(0, 16), files: files.length };
}

const parseEnvFile = (file) => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l)).filter(Boolean)
  .map((m) => [m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]));

// What of the production environment the worker may see: model ids, timeouts, token limits, guardrail modes, feature switches, the
// hosted-model credentials. Databases, queues, Groq and TEI endpoints stay out (the replay does not use them).
const ALLOW = /^(AI_[A-Z0-9_]+|RAG_[A-Z0-9_]+|OLLAMA_[A-Z0-9_]+|CLOUDFLARE_[A-Z0-9_]+|SCOPE_[A-Z0-9_]+|DRAFT_[A-Z0-9_]+)$/;
const DENY = /(DATABASE|PASSWORD|SECRET|MONGO|REDIS|RABBIT|JWT|SMTP|MAIL)/;
const SECRET = /(TOKEN|KEY|SECRET|PASSWORD)/;
const ROLE_MODELS = ['AI_ROUTER_MODEL', 'AI_RETRIEVAL_PLANNER_MODEL', 'AI_RETRIEVAL_TOOL_MODEL', 'AI_CONTEXT_SUFFICIENCY_MODEL', 'AI_ANSWER_MODEL', 'AI_ANSWER_REVISION_MODEL',
  'AI_VERIFIER_MODEL', 'AI_VERIFIER_ESCALATION_MODEL', 'AI_CITATION_ATTRIBUTION_MODEL', 'AI_CONVERSATION_SUMMARY_MODEL', 'AI_MEMORY_EXTRACTION_MODEL', 'AI_ROUTER_FALLBACK_MODEL', 'AI_VISION_MODEL', 'AI_EMBEDDING_MODEL', 'AI_RERANKER_MODEL'];

/** Per-run settings that replace the production copy for this worker process only (never written back anywhere). Names must be non-secret AI_/RAG_/OLLAMA_/SCOPE_/DRAFT_ settings. */
function applyOverrides(env, overrides) {
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (!ALLOW.test(k) || DENY.test(k) || SECRET.test(k) || /^OLLAMA_BASE_URL$/.test(k)) throw new Error(`env override ${k} is not allowed`);
    env[k] = String(v);
  }
  return env;
}

/** The answer types of the content cases the claims judge and the nuggets cover, and the abstention cases (the answer-model comparison covers both). */
const CONTENT_TYPES = ['SEMANTIC_FACTS', 'SCENE_DESCRIPTION', 'MULTIMODAL_FACTS', 'MULTI_SOURCE_FACTS', 'QUOTE'];
const TYPE_SETS = { content: CONTENT_TYPES, abstention: ['ABSTENTION'], 'answer-models': [...CONTENT_TYPES, 'ABSTENTION'] };
/** `spec` is a comma list of set names (content, abstention, answer-models) or answer types. */
function selectCases(cases, spec) {
  if (!spec) return cases;
  const wanted = new Set(String(spec).split(',').flatMap((t) => TYPE_SETS[t.trim()] ?? [t.trim()]));
  return cases.filter((c) => wanted.has(c.answerType));
}

/**
 * The worker's environment: the production AI settings from `envFile` (a copy of the homelab .env; never logged), the local
 * Ollama host that production's own gemma4 reaches, the hosted-model credentials, and the replay switches. Returns the
 * environment and a manifest-safe description (names and model ids, no secret values).
 */
function buildWorkerEnv({ envFile, langfuse, overrides = {} }) {
  const prod = parseEnvFile(envFile);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NODE_PATH: path.join(REPO_ROOT, 'node_modules') };
  for (const [k, v] of Object.entries(prod)) if (ALLOW.test(k) && !DENY.test(k) && !/^OLLAMA_BASE_URL$/.test(k)) env[k] = v;
  // Storage clients are constructed at start-up and never called in a fixture replay; they need a value, not a real bucket.
  for (const k of ['R2_ACCOUNT_ID', 'R2_BUCKET_NAME', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_PUBLIC_DOMAIN']) env[k] = 'unused-in-fixture-replay';
  env.OLLAMA_TEXT_BASE_URL = 'http://127.0.0.1:11434'; // the laptop's Ollama is the host production's reverse tunnel points at
  Object.assign(env, {
    RAG_COMPILED_AI_BASE: COMPILED_BASE,
    RAG_FROZEN_BACKEND_EMBEDDINGS: 'true', // retrieval is replayed from the fixture; embeddings and the reranker service are stubbed
    RAG_EVALUATION_GROQ_DISABLED: 'true',
    RAG_EVALUATION_LANGFUSE_ENABLED: langfuse ? 'true' : 'false',
    LANGFUSE_RELEASE: `gen-ablation-${git(['rev-parse', '--short', 'HEAD'])}`,
    RELEASE_SHA: git(['rev-parse', 'HEAD']),
  });
  applyOverrides(env, overrides);
  if (langfuse) Object.assign(env, { LANGFUSE_BASE_URL: langfuse.baseUrl, LANGFUSE_PUBLIC_KEY: langfuse.publicKey, LANGFUSE_SECRET_KEY: langfuse.secretKey });
  const models = Object.fromEntries(ROLE_MODELS.filter((k) => env[k]).map((k) => [k, env[k]]));
  const hosted = env.AI_CLOUDFLARE_LLM_ENABLED === 'true' ? { model: env.AI_CLOUDFLARE_LLM_MODEL, roles: env.AI_CLOUDFLARE_LLM_ROLES, jsonSchema: env.AI_CLOUDFLARE_LLM_JSON_SCHEMA } : null;
  const names = Object.keys(env).sort();
  const nonSecret = Object.fromEntries(names.filter((k) => !SECRET.test(k) && /^(AI_|RAG_|OLLAMA_|SCOPE_|DRAFT_)/.test(k) && !/URL|HOST/.test(k)).map((k) => [k, env[k]]));
  return { env, description: { roleModels: models, hostedAnswerModel: hosted, ollamaHost: 'http://127.0.0.1:11434 (the laptop that serves production gemma4 through a reverse tunnel)',
    settings: nonSecret, credentialsPresent: names.filter((k) => SECRET.test(k)), envFileSha256: sha256(fs.readFileSync(envFile)).slice(0, 16) } };
}

/** One worker process; requests are sent one at a time. A timeout kills it, and the next request starts a new one. */
class WorkerClient {
  constructor({ env, logFile }) { this.env = env; this.logFile = logFile; this.child = null; this.pending = null; this.hosted = []; this.fallbacks = []; }
  /** Hosted-model calls and fallbacks to the local model seen since the last request started (counted from the worker's own output). */
  noteLine(line) {
    if (line.startsWith('__CFUSAGE__')) { try { this.hosted.push(JSON.parse(line.slice(11))); } catch { /* ignore a torn line */ } return true; }
    const m = /Cloudflare failed for ([A-Z_]+); falling back to Ollama/.exec(line);
    if (m) this.fallbacks.push(m[1]);
    return false;
  }
  async start() {
    const log = fs.createWriteStream(this.logFile, { flags: 'a', mode: 0o600 });
    this.child = cp.spawn(process.execPath, [WORKER], { env: this.env, cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr.on('data', (d) => { log.write(d); for (const l of String(d).split('\n')) this.noteLine(l); });
    let ready; let fail;
    const up = new Promise((res, rej) => { ready = res; fail = rej; });
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      if (this.noteLine(line)) return;
      if (line.startsWith('__READY__')) ready();
      else if (line.startsWith('__BOOT_FAILURE__')) { this.bootFailure = line.slice(16); fail(Object.assign(new Error(`worker boot failure: ${line.slice(16)}`), { fatal: true })); }
      else if (line.startsWith('__RESULT__') && this.pending) { const p = this.pending; this.pending = null; p.resolve(JSON.parse(line.slice(10))); } else if (!line.startsWith('__USAGE__')) log.write(`${line}\n`);
    });
    this.child.on('exit', (code) => { fail(Object.assign(new Error(`worker exited (${code}) before it was ready${this.bootFailure ? `: ${this.bootFailure}` : ''}`), { fatal: true })); if (this.pending) { const p = this.pending; this.pending = null; p.reject(Object.assign(new Error(`worker exited (${code}) during a request`), { crashed: true })); } this.child = null; });
    await Promise.race([up, new Promise((_, rej) => setTimeout(() => rej(new Error('worker not ready after 300 s')), 300_000))]);
  }
  async request(payload, timeoutMs) {
    if (!this.child) await this.start();
    this.hosted = []; this.fallbacks = [];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending = null; this.kill(); reject(Object.assign(new Error(`no result after ${timeoutMs} ms`), { timeout: true })); }, timeoutMs);
      this.pending = { resolve: (v) => { clearTimeout(timer); setTimeout(() => resolve({ ...v, hostedCalls: this.hosted, hostedFallbacks: this.fallbacks }), 150); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }
  kill() { if (this.child) { this.child.kill('SIGKILL'); this.child = null; } }
  async stop() { if (this.child) { try { this.child.stdin.write('{"stop":true}\n'); } catch { /* already gone */ } await new Promise((r) => setTimeout(r, 1500)); this.kill(); } }
}

function loadHeldOut() {
  const rows = JSON.parse(fs.readFileSync(path.join(DATASET_DIR, 'held_out.json'), 'utf8'));
  const fixtures = JSON.parse(fs.readFileSync(path.join(DATASET_DIR, 'held_out-fixtures.json'), 'utf8'));
  return rows.map((r) => ({ id: r.id, row: r, fixture: fixtures[r.id], bucket: r.metadata.bucket, answerType: r.metadata.answerType, question: r.input.question,
    referenceAnswer: r.expectedOutput.referenceAnswer ?? null, relevantEvidenceIds: r.expectedOutput.relevantEvidenceIds ?? [] })).sort((a, b) => a.id.localeCompare(b.id));
}

const uuid = () => crypto.randomUUID();
module.exports = { applyOverrides, selectCases, TYPE_SETS, BUILD_DIR, COMPILED_BASE, DATASET_DIR, assertCleanAndFrozen, ensureBuild, buildWorkerEnv, WorkerClient, loadHeldOut, parseEnvFile, git, uuid };
