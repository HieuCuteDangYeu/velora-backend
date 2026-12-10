const test = require('node:test');
const assert = require('node:assert');
const { summarize, quantile } = require('./summarize.cjs');
const t = (scenario, extra = {}) => ({ scenario, settled: true, probe: { probes: 10, unstable: 1, violations: 0 }, parity: { divergence: 0 }, ...extra });
test('summarize groups by scenario and sums probes, violations and divergence', () => {
  const rows = summarize([t('kill', { midJob: true, recoveryMs: 100000 }), t('kill', { midJob: false, recoveryMs: 120000, probe: { probes: 5, unstable: 0, violations: 2 }, parity: { divergence: 3 } }), t('baseline', { timeToSearchableMs: 1700 })]);
  const kill = rows.find((r) => r.scenario === 'kill');
  assert.deepStrictEqual([kill.trials, kill.faultLandedMidJob, kill.probes, kill.probeViolations, kill.divergenceAfterRecovery], [2, 1, 15, 2, 3]);
  assert.strictEqual(kill.timeP50, '110.0');
  assert.strictEqual(rows.find((r) => r.scenario === 'baseline').timeKind, 'publish_to_searchable_s');
});
test('quantile', () => { assert.strictEqual(quantile([1, 2, 3, 4], 0.5), 2.5); });
