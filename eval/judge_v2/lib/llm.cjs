'use strict';
/**
 * Judge clients. A judge is { id, family, model, json(prompt, schema) -> parsed object }.
 *
 *   makeClaudeJudge   `claude -p` in a tool-less, settings-less, non-persistent session (the same transport the
 *                     existing judge uses). Pinned to a model id. Temperature, when given, goes in through the CLI's
 *                     extra-body variable with thinking off (see samplingEnvironment).
 *   makeCodexJudge    `codex exec` with --output-schema and the user's Codex config ignored, for a non-Claude juror.
 *                     Needs the local bridge in ~/.codex/config.toml to be running; it is not started from here.
 *   makeCopilotJudge  `copilot -p` with every tool denied, for a non-Claude juror (the model id picks the family).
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

function runProcess(cmd, args, { input, env, timeoutMs, cwd }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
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

/** Temperature is sent as an extra request field; the API only accepts it with extended thinking switched off. */
const samplingEnvironment = (temperature) => (temperature === undefined ? {}
  : { MAX_THINKING_TOKENS: '0', CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ temperature }) });

function makeClaudeJudge({ model, systemPrompt, temperature, timeoutMs = 300_000, retries = 2, run = runProcess } = {}) {
  if (!model) throw new Error('a pinned model id is required');
  return {
    id: `claude:${model}`, family: 'anthropic', model,
    async json(prompt, schema) {
      return withRetries(async () => {
        const res = await run('claude', ['-p', '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(schema),
          '--no-session-persistence', '--disable-slash-commands', '--tools', '', '--setting-sources', '',
          ...(systemPrompt ? ['--system-prompt', systemPrompt] : [])],
        { input: prompt, env: { ...claudeEnvironment(), ...samplingEnvironment(temperature) }, timeoutMs });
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

/** The `openai_base_url` line of ~/.codex/config.toml (the local bridge), so it survives --ignore-user-config. */
function codexBaseUrl(file = path.join(os.homedir(), '.codex', 'config.toml')) {
  try { return /^openai_base_url\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? null; } catch { return null; }
}

// The user's Codex config, rules, hooks, plugins, apps, memories, browser and web search are all left out. Codex cannot
// switch its shell tool off; it runs in a read-only sandbox (no network) from an empty folder.
const CODEX_LOCKDOWN = ['--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral',
  '-c', 'features.hooks=false', '-c', 'features.plugins=false', '-c', 'features.apps=false', '-c', 'features.memories=false',
  '-c', 'features.browser_use=false', '-c', 'features.multi_agent=false', '-c', 'web_search=disabled'];

function makeCodexJudge({ model, effort = 'low', baseUrl = codexBaseUrl(), timeoutMs = 300_000, retries = 1, run = runProcess } = {}) {
  if (!model) throw new Error('a pinned model id is required');
  return {
    id: `codex:${model}`, family: 'openai', model, effort,
    async json(prompt, schema) {
      return withRetries(async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-codex-'));
        const work = path.join(dir, 'work');
        fs.mkdirSync(work);
        const schemaFile = path.join(dir, 'schema.json');
        const outFile = path.join(dir, 'out.json');
        fs.writeFileSync(schemaFile, JSON.stringify(schema));
        try {
          const res = await run('codex', ['exec', '-m', model, ...CODEX_LOCKDOWN, '-c', `model_reasoning_effort=${effort}`,
            ...(baseUrl ? ['-c', `openai_base_url=${baseUrl}`] : []), '-C', work, '--output-schema', schemaFile, '-o', outFile, '-'],
          { input: prompt, env: { ...process.env }, timeoutMs, cwd: work });
          if (res.code !== 0 || !fs.existsSync(outFile)) throw new Error(`codex judge failed (exit ${res.code}): ${String(res.stderr).slice(-200)}`);
          return JSON.parse(fs.readFileSync(outFile, 'utf8'));
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }, { retries });
    },
  };
}

/** The JSON object in a free-text reply (code fences and surrounding words are dropped). */
function parseJsonReply(text) {
  const s = String(text);
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('reply holds no JSON object');
  return JSON.parse(s.slice(a, b + 1));
}

// Judged text is untrusted: no tool is available, shell/write/url are denied as well, and MCP servers are off.
const COPILOT_LOCKDOWN = ['--available-tools=none', '--deny-tool=shell', '--deny-tool=write', '--deny-tool=url',
  '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--no-color'];

/**
 * GitHub Copilot CLI as a non-Claude juror. It has no output-schema or temperature option: the schema is stated in the
 * prompt, the reply is parsed, and the judge functions validate the verdicts. A reply that asked for a tool is rejected.
 */
function makeCopilotJudge({ model, disabledMcpServers = [], timeoutMs = 300_000, retries = 2, run = runProcess } = {}) {
  if (!model) throw new Error('a pinned model id is required');
  const family = /^claude/i.test(model) ? 'anthropic' : /^gpt|^o[0-9]/i.test(model) ? 'openai' : 'unknown';
  return {
    id: `copilot:${model}`, family, model,
    async json(prompt, schema) {
      return withRetries(async () => {
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-copilot-'));
        try {
          const full = `${prompt}\n\nReply with only one JSON object that matches this JSON schema, keys in this order, no other text:\n${JSON.stringify(schema)}`;
          const res = await run('copilot', ['-p', full, '--output-format', 'json', '--model', model, ...COPILOT_LOCKDOWN,
            ...disabledMcpServers.flatMap((s) => ['--disable-mcp-server', s])], { input: '', env: { ...process.env }, timeoutMs, cwd });
          if (res.code !== 0) throw new Error(`copilot judge failed (exit ${res.code}): ${String(res.stderr || res.stdout).slice(-200)}`);
          const messages = res.stdout.split('\n').flatMap((l) => { try { const e = JSON.parse(l); return e.type === 'assistant.message' ? [e.data] : []; } catch { return []; } });
          if (!messages.length) throw new Error('copilot judge returned no message');
          if (messages.some((m) => m.toolRequests?.length)) throw new Error('copilot judge asked for a tool; reply rejected');
          return parseJsonReply(messages[messages.length - 1].content);
        } finally {
          fs.rmSync(cwd, { recursive: true, force: true });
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

module.exports = { codexBaseUrl, makeCopilotJudge, parseJsonReply, assertJurorAllowed, claudeEnvironment, makeClaudeJudge, makeCodexJudge, makeFakeJudge, mapLimit, withRetries, runProcess };
