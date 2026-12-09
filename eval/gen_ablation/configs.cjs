'use strict';
/**
 * The ablation configurations, in run order. Each is a set of overrides on the production defaults
 * (libs/common/src/ai/rag-experiment-flags.ts); a config never changes anything else.
 * `expectSkipped` is what the workflow must report as skipped when the config runs: a mismatch means the flag did not
 * take effect and the answer is discarded as a failure rather than scored under the wrong label.
 */
const CONFIGS = [
  { name: 'full', overrides: {}, expectSkipped: [] },
  { name: 'naive_rag', overrides: { NAIVE_RAG: true }, expectSkipped: null }, // the naive graph skips many steps; checked as non-empty
  { name: 'no_verifier', overrides: { USE_VERIFIER: false }, expectSkipped: ['verifierNode'] },
  { name: 'no_sufficiency_check', overrides: { USE_SUFFICIENCY_CHECK: false }, expectSkipped: ['contextSufficiencyNode'] },
  { name: 'transcript_only', overrides: { USE_FRAME_EVIDENCE: false }, expectSkipped: null },
  { name: 'no_reranker', overrides: { USE_RERANKER: false }, expectSkipped: null },
  { name: 'no_evidence_guardrail', overrides: { USE_EVIDENCE_GUARDRAIL: false }, expectSkipped: null },
];

/** Not run, with the reason the summary states. */
const NOT_RUN = {
  no_section_summaries: 'Goal 2 found section summaries are never read at answer time: USE_SECTION_SUMMARIES only switches section-level transcript search, and serving has it off, so this row would equal full.',
};

module.exports = { CONFIGS, NOT_RUN };
