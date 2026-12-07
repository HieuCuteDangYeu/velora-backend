'use strict';
/**
 * Judge clients. A judge is { id, family, model, json(prompt, schema) -> parsed object }.
 *
 *   makeClaudeJudge   `claude -p` in a tool-less, settings-less, non-persistent session (the same transport the
 *                     existing judge uses). Pinned to a model id. The CLI has no temperature option, so the
 *                     temperature-0 request in settings.json cannot be enforced; that is recorded, not hidden.
 *   makeCodexJudge    `codex exec` with --output-schema, for a non-Claude juror. Usable only when the Codex
 *                     endpoint in ~/.codex/config.toml answers; it is not started or reconfigured from here.
 *   makeFakeJudge     for tests.
 *
 * A juror whose family wrote the answers being judged is refused (assertJurorAllowed).
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assertJurorAllowed(model, denied) {
  const hit = denied.find((family) => new RegExp(family, 'i').test(String(model)));
  if (hit) throw new Error(`juror ${model} is refused: ${hit} models generate the answers under judgement`);
}

function claudeEnvironment() {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TERM: 'dumb', NO_COLOR: '1' };
  for (const key of ['CLAUDE_CONFIG_DIR', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function runProcess(cmd, args, { input, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${cmd} timed out after ${timeoutMs} ms`)); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

/** Retries a flaky call a few times with a growing pause; a call that keeps failing throws. */
async function withRetries(fn, { retries = 2, delayMs = 1500 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await fn(); } catch (error) {
      if (error.quota || attempt >= retries) throw error;
      await sleep(delayMs * (attempt + 1));
    }
  }
}

function makeClaudeJudge({ model, systemPrompt, timeoutMs = 300_000, retries = 2, run = runProcess } = {}) {
  if (!model) throw new Error('a pinned model id is required');
  return {
    id: `claude:${model}`, family: 'anthropic', model,
    async json(prompt, schema) {
      return withRetries(async () => {
        const res = await run('claude', ['-p', '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(schema),
          '--no-session-persistence', '--disable-slash-commands', '--tools', '', '--setting-sources', '',
          ...(systemPrompt ? ['--system-prompt', systemPrompt] : [])],
        { input: prompt, env: claudeEnvironment(), timeoutMs });
        let envelope;
        try { envelope = JSON.parse(res.stdout); } catch { envelope = undefined; }
        if (res.code !== 0 || envelope?.is_error) {
          const error = new Error(`claude judge failed (exit ${res.code}): ${String(envelope?.result ?? res.stderr ?? '').slice(0, 200)}`);
          // A spent usage limit will not come back on retry: the runner stops instead of logging hundreds of failures.
          error.quota = /hit your [^.]*limit|usage limit|limit[^.]*resets/i.test(error.message);
          throw error;
        }
        if (!envelope?.structured_output || typeof envelope.structured_output !== 'object') throw new Error('claude judge returned no structured output');
        return envelope.structured_output;
      }, { retries });
    },
  };
}

function makeCodexJudge({ model, timeoutMs = 300_000, retries = 1, run = runProcess } = {}) {
  if (!model) throw new Error('a pinned model id is required');
  return {
    id: `codex:${model}`, family: 'openai', model,
    async json(prompt, schema) {
      return withRetries(async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-codex-'));
        const schemaFile = path.join(dir, 'schema.json');
        const outFile = path.join(dir, 'out.json');
        fs.writeFileSync(schemaFile, JSON.stringify(schema));
        try {
          const res = await run('codex', ['exec', '-m', model, '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral',
            '--output-schema', schemaFile, '-o', outFile, '-'], { input: prompt, env: { ...process.env }, timeoutMs });
          if (res.code !== 0 || !fs.existsSync(outFile)) throw new Error(`codex judge failed (exit ${res.code}): ${String(res.stderr).slice(-200)}`);
          return JSON.parse(fs.readFileSync(outFile, 'utf8'));
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }, { retries });
    },
  };
}

function makeFakeJudge(fn, { id = 'fake:judge', family = 'fake' } = {}) {
  const calls = [];
  return { id, family, model: id, calls, async json(prompt, schema) { calls.push({ prompt, schema }); return fn(prompt, schema, calls.length); } };
}

/** Runs `fn` over items with at most `limit` in flight. Results keep input order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

module.exports = { assertJurorAllowed, claudeEnvironment, makeClaudeJudge, makeCodexJudge, makeFakeJudge, mapLimit, withRetries, runProcess };
