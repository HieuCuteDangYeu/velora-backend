import {
  DEFAULT_RAG_EXPERIMENT_FLAGS,
  RAG_EXPERIMENT_FLAG_NAMES,
  effectiveRagExperimentFlags,
  isDefaultRagExperimentFlags,
  normalizedConvexWeights,
  readRagExperimentFlagsFromEnv,
  resolveRagExperimentFlags,
  toIndexFusionOptions,
} from './rag-experiment-flags';

const GATE = { AI_EVAL_OVERRIDES_ENABLED: 'true' };

describe('rag experiment flags', () => {
  it('defaults keep today\'s behaviour: everything on, rrf k=60, naive off', () => {
    const d = DEFAULT_RAG_EXPERIMENT_FLAGS;
    expect(
      RAG_EXPERIMENT_FLAG_NAMES.filter((n) => n.startsWith('USE_')).every(
        (n) => d[n] === true,
      ),
    ).toBe(true);
    expect([d.FUSION_MODE, d.RRF_K, d.NAIVE_RAG]).toEqual(['rrf', 60, false]);
    expect(resolveRagExperimentFlags({ env: {} })).toMatchObject({
      source: 'default',
      nonDefault: [],
      overrideIgnored: false,
    });
  });

  it('reads every flag from the environment under its own name', () => {
    const { flags, errors } = readRagExperimentFlagsFromEnv({
      USE_RERANKER: 'false',
      USE_SUFFICIENCY_CHECK: '0',
      USE_VERIFIER: 'off',
      USE_EVIDENCE_GUARDRAIL: 'false',
      USE_SECTION_SUMMARIES: 'false',
      USE_KEYWORD_BRANCH: 'false',
      USE_TAG_BRANCH: 'false',
      USE_VECTOR_BRANCH: 'false',
      USE_FRAME_EVIDENCE: 'false',
      FUSION_MODE: 'CONVEX',
      RRF_K: '30',
      CONVEX_WEIGHTS: '0.5,0.25,0.25',
      NAIVE_RAG: 'true',
      NAIVE_TOP_K: '5',
    });
    expect(errors).toEqual([]);
    expect(flags).toMatchObject({
      USE_RERANKER: false,
      USE_VERIFIER: false,
      USE_FRAME_EVIDENCE: false,
      FUSION_MODE: 'convex',
      RRF_K: 30,
      CONVEX_WEIGHTS: { vector: 0.5, keyword: 0.25, tag: 0.25 },
      NAIVE_RAG: true,
      NAIVE_TOP_K: 5,
    });
  });

  it('an invalid environment value keeps the default and is reported', () => {
    const { flags, errors } = readRagExperimentFlagsFromEnv({
      USE_VERIFIER: 'maybe',
      RRF_K: '0',
      FUSION_MODE: 'sum',
      CONVEX_WEIGHTS: '1,2',
    });
    expect(flags).toEqual(DEFAULT_RAG_EXPERIMENT_FLAGS);
    expect(errors).toHaveLength(4);
  });

  it('accepts CONVEX_WEIGHTS as JSON', () => {
    const { flags } = readRagExperimentFlagsFromEnv({
      CONVEX_WEIGHTS: '{"vector":2,"keyword":1,"tag":1}',
    });
    expect(normalizedConvexWeights(flags.CONVEX_WEIGHTS)).toEqual({
      vector: 0.5,
      keyword: 0.25,
      tag: 0.25,
    });
  });

  it('a per-request override is honoured only when the gate is on', () => {
    const off = resolveRagExperimentFlags({
      env: {},
      override: { USE_VERIFIER: false },
    });
    expect(off.overrideIgnored).toBe(true);
    expect(off.flags.USE_VERIFIER).toBe(true);
    expect(off.source).toBe('default');

    const on = resolveRagExperimentFlags({
      env: GATE,
      override: { USE_VERIFIER: false, RRF_K: 20 },
    });
    expect(on.overrideIgnored).toBe(false);
    expect(on.source).toBe('request');
    expect(on.nonDefault).toEqual(['USE_VERIFIER', 'RRF_K']);
  });

  it('a request override layers on the environment flags', () => {
    const r = resolveRagExperimentFlags({
      env: { ...GATE, USE_RERANKER: 'false' },
      override: { USE_VERIFIER: false },
    });
    expect(r.nonDefault).toEqual(['USE_RERANKER', 'USE_VERIFIER']);
  });

  it('a malformed override is an error, never a silent default', () => {
    for (const override of [
      { USE_VERIFIER: 'sometimes' },
      { NOT_A_FLAG: true },
      { FUSION_MODE: 'weighted' },
      ['USE_VERIFIER'],
    ]) {
      const r = resolveRagExperimentFlags({ env: GATE, override });
      expect(r.overrideError).toBeDefined();
      expect(r.flags).toEqual(DEFAULT_RAG_EXPERIMENT_FLAGS);
    }
  });

  it('switching off every retrieval branch is rejected, but the naive baseline is not', () => {
    const none = {
      USE_VECTOR_BRANCH: false,
      USE_KEYWORD_BRANCH: false,
      USE_TAG_BRANCH: false,
    };
    expect(
      resolveRagExperimentFlags({ env: GATE, override: none }).overrideError,
    ).toMatch(/at least one/);
    expect(
      resolveRagExperimentFlags({
        env: GATE,
        override: { ...none, NAIVE_RAG: true },
      }).overrideError,
    ).toBeUndefined();
  });

  it('an empty override is no override', () => {
    const r = resolveRagExperimentFlags({ env: GATE, override: {} });
    expect(r).toMatchObject({ source: 'default', overrideIgnored: false });
    expect(isDefaultRagExperimentFlags(r.flags)).toBe(true);
  });

  it('the naive baseline is dense top-k only and leaves the frame flag alone', () => {
    const e = effectiveRagExperimentFlags({
      ...DEFAULT_RAG_EXPERIMENT_FLAGS,
      NAIVE_RAG: true,
      USE_FRAME_EVIDENCE: false,
    });
    expect(e).toMatchObject({
      USE_VECTOR_BRANCH: true,
      USE_KEYWORD_BRANCH: false,
      USE_TAG_BRANCH: false,
      USE_RERANKER: false,
      USE_SECTION_SUMMARIES: false,
      USE_SUFFICIENCY_CHECK: false,
      USE_VERIFIER: false,
      USE_EVIDENCE_GUARDRAIL: false,
      USE_FRAME_EVIDENCE: false,
    });
    expect(effectiveRagExperimentFlags(DEFAULT_RAG_EXPERIMENT_FLAGS)).toBe(
      DEFAULT_RAG_EXPERIMENT_FLAGS,
    );
  });

  it('the index only hears about fusion when it differs from rrf k=60', () => {
    expect(toIndexFusionOptions(DEFAULT_RAG_EXPERIMENT_FLAGS)).toBeUndefined();
    expect(
      toIndexFusionOptions({
        ...DEFAULT_RAG_EXPERIMENT_FLAGS,
        CONVEX_WEIGHTS: { vector: 1, keyword: 1, tag: 1 },
      }),
    ).toBeUndefined();
    expect(
      toIndexFusionOptions({ ...DEFAULT_RAG_EXPERIMENT_FLAGS, RRF_K: 10 }),
    ).toMatchObject({ fusionMode: 'rrf', rrfK: 10 });
    expect(
      toIndexFusionOptions({
        ...DEFAULT_RAG_EXPERIMENT_FLAGS,
        FUSION_MODE: 'convex',
        CONVEX_WEIGHTS: { vector: 2, keyword: 1, tag: 1 },
      }),
    ).toMatchObject({
      fusionMode: 'convex',
      convexWeights: { vector: 0.5, keyword: 0.25, tag: 0.25 },
    });
  });

  it('KEYWORD_QUERY_MODE defaults to all_words, is settable per request and is validated', () => {
    expect(DEFAULT_RAG_EXPERIMENT_FLAGS.KEYWORD_QUERY_MODE).toBe('all_words');
    expect(toIndexFusionOptions(DEFAULT_RAG_EXPERIMENT_FLAGS)).toBeUndefined();
    const ok = resolveRagExperimentFlags({
      env: GATE,
      override: { KEYWORD_QUERY_MODE: 'ANY_WORDS' },
    });
    expect(ok.overrideError).toBeUndefined();
    expect(ok.nonDefault).toEqual(['KEYWORD_QUERY_MODE']);
    expect(toIndexFusionOptions(ok.flags)).toMatchObject({
      fusionMode: 'rrf',
      rrfK: 60,
      keywordQueryMode: 'any_words',
    });
    const bad = resolveRagExperimentFlags({
      env: GATE,
      override: { KEYWORD_QUERY_MODE: 'some_words' },
    });
    expect(bad.overrideError).toMatch(/KEYWORD_QUERY_MODE must be/);
    expect(
      readRagExperimentFlagsFromEnv({ KEYWORD_QUERY_MODE: 'any_words' }).flags
        .KEYWORD_QUERY_MODE,
    ).toBe('any_words');
  });
});
