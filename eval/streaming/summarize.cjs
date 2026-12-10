#!/usr/bin/env node
/* trials.jsonl (from fault.cjs) -> fault_scenarios.csv: one row per scenario.
 *   node eval/streaming/summarize.cjs <dir containing trials.jsonl> */
const fs = require('node:fs');
const path = require('node:path');
function quantile(v, q) { if (!v.length) return ''; const s = [...v].sort((a, b) => a - b), i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }
const f1 = (x) => (x === '' ? '' : (x / 1000).toFixed(1));
function summarize(trials) {
  const by = new Map();
  for (const t of trials) (by.get(t.scenario) || by.set(t.scenario, []).get(t.scenario)).push(t);
  const rows = [];
  for (const [scenario, ts] of by) {
    const valid = ts.filter((t) => !t.error && t.settled !== false && (scenario === 'control' || t.parity));
    const timed = ts.filter((t) => Number.isFinite(t.recoveryMs ?? t.timeToSearchableMs));
    const times = timed.map((t) => t.recoveryMs ?? t.timeToSearchableMs);
    rows.push({
      scenario, trials: ts.length, recovered: ts.filter((t) => t.settled).length,
      faultLandedMidJob: scenario === 'kill' || scenario === 'qdrant_restart' ? ts.filter((t) => t.midJob).length : '',
      probes: ts.reduce((a, t) => a + t.probe.probes, 0), unstableProbes: ts.reduce((a, t) => a + t.probe.unstable, 0),
      probeViolations: ts.reduce((a, t) => a + t.probe.violations, 0),
      divergenceAfterRecovery: ts.some((t) => t.parity) ? ts.reduce((a, t) => a + (t.parity?.divergence ?? 0), 0) : '',
      timeKind: scenario === 'baseline' || scenario === 'duplicate' ? 'publish_to_searchable_s' : 'fault_to_consistent_s',
      timeP50: f1(quantile(times, 0.5)), timeMax: f1(times.length ? Math.max(...times) : ''),
      replacementWorkerRestarts: ts.reduce((a, t) => a + (t.replacementRestarts || 0), 0),
      invalidTrials: ts.length - valid.length,
    });
  }
  return rows;
}
function toCsv(rows) { const cols = Object.keys(rows[0]); return `${[cols.join(','), ...rows.map((r) => cols.map((c) => r[c]).join(','))].join('\n')}\n`; }
module.exports = { summarize, toCsv, quantile };
if (require.main === module) {
  const dir = process.argv[2];
  const trials = fs.readFileSync(path.join(dir, 'trials.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const csv = toCsv(summarize(trials));
  fs.writeFileSync(path.join(dir, 'fault_scenarios.csv'), csv); process.stdout.write(csv);
}
