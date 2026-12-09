/**
 * Component switches for ablation experiments on the assistant workflow and on retrieval.
 *
 * Every default is today's behaviour. A flag can be set per process (environment variable of the
 * same name) and, when the service allows it, per request (`experimentFlags` on the
 * `ai.stream_question` payload), so one running service can serve several configurations.
 *
 * Per-request overrides are an evaluation feature: they are honoured only when the receiving
 * service sets AI_EVAL_OVERRIDES_ENABLED=true (default false). Chat traffic never carries them.
 * A malformed override is an error, never a silent fall-back to the defaults, so a mislabelled
 * run cannot happen.
 */
export type RagFusionMode = 'rrf' | 'convex';

/**
 * How the keyword branch turns the query text into a full-text query.
 * `all_words`: websearch_to_tsquery, every word must occur in the chunk (today's behaviour).
 * `any_words`: the OR of the words, ranked by ts_rank.
 */
export type RagKeywordQueryMode = 'all_words' | 'any_words';

export interface RagConvexWeights {
  vector: number;
  keyword: number;
  tag: number;
}

export interface RagExperimentFlags {
  /** Neural (TEI) reranker. Off: keep the first rerankLimit retrieved chunks in retrieval order. */
  USE_RERANKER: boolean;
  /** Context sufficiency check. Off: the retrieved context is always accepted. */
  USE_SUFFICIENCY_CHECK: boolean;
  /** Answer verifier. Off: the draft is accepted as verified. */
  USE_VERIFIER: boolean;
  /** Evidence guardrail (screening retrieved text before it reaches the prompt). */
  USE_EVIDENCE_GUARDRAIL: boolean;
  /** Section summaries of long videos in the reel -> section -> chunk search. Off: chunks of candidate reels directly. */
  USE_SECTION_SUMMARIES: boolean;
  /** Full-text branch of hybrid retrieval. */
  USE_KEYWORD_BRANCH: boolean;
  /** Tag branch of hybrid retrieval. */
  USE_TAG_BRANCH: boolean;
  /** Dense (vector) branch of hybrid retrieval. */
  USE_VECTOR_BRANCH: boolean;
  /** Frame (visual scene) evidence. Off: no visual-scene search and no VISUAL evidence. */
  USE_FRAME_EVIDENCE: boolean;
  /** How the keyword branch builds its full-text query (see RagKeywordQueryMode). Only matters while USE_KEYWORD_BRANCH is on. */
  KEYWORD_QUERY_MODE: RagKeywordQueryMode;
  FUSION_MODE: RagFusionMode;
  /** The k of reciprocal rank fusion, 1 / (k + rank). */
  RRF_K: number;
  /** Weights of the convex combination of min-max normalised branch scores (used when FUSION_MODE=convex). */
  CONVEX_WEIGHTS: RagConvexWeights;
  /** Baseline: dense top-k -> draft. No router, no checks, no verifier, no rerank, no section hierarchy. */
  NAIVE_RAG: boolean;
  /** k of the naive baseline. */
  NAIVE_TOP_K: number;
}

export const DEFAULT_RAG_EXPERIMENT_FLAGS: Readonly<RagExperimentFlags> =
  Object.freeze({
    USE_RERANKER: true,
    USE_SUFFICIENCY_CHECK: true,
    USE_VERIFIER: true,
    USE_EVIDENCE_GUARDRAIL: true,
    USE_SECTION_SUMMARIES: true,
    USE_KEYWORD_BRANCH: true,
    USE_TAG_BRANCH: true,
    USE_VECTOR_BRANCH: true,
    USE_FRAME_EVIDENCE: true,
    KEYWORD_QUERY_MODE: 'all_words',
    FUSION_MODE: 'rrf',
    RRF_K: 60,
    CONVEX_WEIGHTS: Object.freeze({ vector: 0.6, keyword: 0.3, tag: 0.1 }),
    NAIVE_RAG: false,
    NAIVE_TOP_K: 8,
  });

export const RAG_EXPERIMENT_FLAG_NAMES = Object.keys(
  DEFAULT_RAG_EXPERIMENT_FLAGS,
) as Array<keyof RagExperimentFlags>;

export const RAG_OVERRIDE_GATE_ENV = 'AI_EVAL_OVERRIDES_ENABLED';

const BOOLEAN_FLAGS: ReadonlyArray<keyof RagExperimentFlags> = [
  'USE_RERANKER',
  'USE_SUFFICIENCY_CHECK',
  'USE_VERIFIER',
  'USE_EVIDENCE_GUARDRAIL',
  'USE_SECTION_SUMMARIES',
  'USE_KEYWORD_BRANCH',
  'USE_TAG_BRANCH',
  'USE_VECTOR_BRANCH',
  'USE_FRAME_EVIDENCE',
  'NAIVE_RAG',
];

type Parsed =
  | { ok: true; value: RagExperimentFlags[keyof RagExperimentFlags] }
  | { ok: false; error: string };

function parseBoolean(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(v)) return true;
    if (['false', '0', 'no', 'off'].includes(v)) return false;
  }
  return undefined;
}

function parseWeights(raw: unknown): RagConvexWeights | undefined {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('{')) {
      try {
        obj = JSON.parse(text);
      } catch {
        return undefined;
      }
    } else {
      const parts = text.split(',').map((p) => Number(p.trim()));
      if (parts.length !== 3) return undefined;
      obj = { vector: parts[0], keyword: parts[1], tag: parts[2] };
    }
  }
  if (!obj || typeof obj !== 'object') return undefined;
  const { vector, keyword, tag } = obj as Record<string, unknown>;
  const w = [vector, keyword, tag];
  if (!w.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0)) {
    return undefined;
  }
  if ((w as number[]).reduce((a, b) => a + b, 0) <= 0) return undefined;
  return { vector, keyword, tag } as RagConvexWeights;
}

function parseOne(name: keyof RagExperimentFlags, raw: unknown): Parsed {
  if (BOOLEAN_FLAGS.includes(name)) {
    const v = parseBoolean(raw);
    return v === undefined
      ? { ok: false, error: `${name} must be true or false` }
      : { ok: true, value: v };
  }
  if (name === 'KEYWORD_QUERY_MODE') {
    const v = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    return v === 'all_words' || v === 'any_words'
      ? { ok: true, value: v }
      : {
          ok: false,
          error: 'KEYWORD_QUERY_MODE must be all_words or any_words',
        };
  }
  if (name === 'FUSION_MODE') {
    const v = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    return v === 'rrf' || v === 'convex'
      ? { ok: true, value: v }
      : { ok: false, error: 'FUSION_MODE must be rrf or convex' };
  }
  if (name === 'CONVEX_WEIGHTS') {
    const v = parseWeights(raw);
    return v
      ? { ok: true, value: v }
      : {
          ok: false,
          error:
            'CONVEX_WEIGHTS must be "vector,keyword,tag" or {vector,keyword,tag}: three non-negative numbers, not all zero',
        };
  }
  // RRF_K and NAIVE_TOP_K are positive integers.
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  const max = name === 'RRF_K' ? 1000 : 100;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max
    ? { ok: true, value: n }
    : { ok: false, error: `${name} must be an integer from 1 to ${max}` };
}

export interface FlagParseResult {
  flags: RagExperimentFlags;
  errors: string[];
}

function apply(
  base: RagExperimentFlags,
  source: Record<string, unknown>,
  { strictKeys }: { strictKeys: boolean },
): FlagParseResult {
  const flags: RagExperimentFlags = {
    ...base,
    CONVEX_WEIGHTS: { ...base.CONVEX_WEIGHTS },
  };
  const errors: string[] = [];
  if (strictKeys) {
    for (const key of Object.keys(source)) {
      if (!(RAG_EXPERIMENT_FLAG_NAMES as string[]).includes(key)) {
        errors.push(`unknown flag ${key}`);
      }
    }
  }
  for (const name of RAG_EXPERIMENT_FLAG_NAMES) {
    const raw = source[name];
    if (raw === undefined || raw === null || raw === '') continue;
    const parsed = parseOne(name, raw);
    if (parsed.ok) {
      (flags as unknown as Record<string, unknown>)[name] = parsed.value;
    } else {
      errors.push(parsed.error);
    }
  }
  return { flags, errors };
}

/**
 * Flags from the process environment. An invalid value keeps the default and is reported in
 * `errors` (the caller logs it): a typo in an env file must not take the service down.
 */
export function readRagExperimentFlagsFromEnv(
  env: Record<string, string | undefined> = process.env,
): FlagParseResult {
  return apply(
    {
      ...DEFAULT_RAG_EXPERIMENT_FLAGS,
      CONVEX_WEIGHTS: { ...DEFAULT_RAG_EXPERIMENT_FLAGS.CONVEX_WEIGHTS },
    },
    env,
    { strictKeys: false },
  );
}

export interface ResolvedRagExperimentFlags {
  flags: RagExperimentFlags;
  /** Where the effective set came from. */
  source: 'default' | 'env' | 'request';
  /** An override was sent but the service does not honour overrides (AI_EVAL_OVERRIDES_ENABLED is not true). */
  overrideIgnored: boolean;
  /** Names whose effective value differs from the defaults. */
  nonDefault: string[];
  /** Problems in the environment values (kept default) and in the request override (fatal, see `overrideError`). */
  envErrors: string[];
  overrideError?: string;
}

export function nonDefaultFlagNames(flags: RagExperimentFlags): string[] {
  return RAG_EXPERIMENT_FLAG_NAMES.filter(
    (name) =>
      JSON.stringify(flags[name]) !==
      JSON.stringify(DEFAULT_RAG_EXPERIMENT_FLAGS[name]),
  );
}

export function isDefaultRagExperimentFlags(
  flags: RagExperimentFlags,
): boolean {
  return nonDefaultFlagNames(flags).length === 0;
}

/**
 * The flags one request runs with: environment over defaults, then the request override on top when the
 * gate allows it. A malformed override sets `overrideError` and leaves the environment flags in
 * `flags`; the caller must reject the request instead of running it.
 */
export function resolveRagExperimentFlags(input: {
  env?: Record<string, string | undefined>;
  override?: unknown;
}): ResolvedRagExperimentFlags {
  const env = input.env ?? process.env;
  const fromEnv = readRagExperimentFlagsFromEnv(env);
  let flags = fromEnv.flags;
  let source: ResolvedRagExperimentFlags['source'] = 'default';
  if (nonDefaultFlagNames(flags).length > 0) source = 'env';

  const hasOverride =
    input.override !== undefined &&
    input.override !== null &&
    !(
      typeof input.override === 'object' &&
      Object.keys(input.override as object).length === 0
    );
  let overrideIgnored = false;
  let overrideError: string | undefined;
  if (hasOverride) {
    if (parseBoolean(env[RAG_OVERRIDE_GATE_ENV]) !== true) {
      overrideIgnored = true;
    } else if (
      typeof input.override !== 'object' ||
      Array.isArray(input.override)
    ) {
      overrideError = 'experimentFlags must be an object';
    } else {
      const merged = apply(flags, input.override as Record<string, unknown>, {
        strictKeys: true,
      });
      if (merged.errors.length > 0) {
        overrideError = merged.errors.join('; ');
      } else if (
        !merged.flags.NAIVE_RAG &&
        !merged.flags.USE_VECTOR_BRANCH &&
        !merged.flags.USE_KEYWORD_BRANCH &&
        !merged.flags.USE_TAG_BRANCH
      ) {
        overrideError =
          'at least one of USE_VECTOR_BRANCH, USE_KEYWORD_BRANCH, USE_TAG_BRANCH must be true';
      } else {
        flags = merged.flags;
        source = 'request';
      }
    }
  }
  return {
    flags,
    source,
    overrideIgnored,
    nonDefault: nonDefaultFlagNames(flags),
    envErrors: fromEnv.errors,
    ...(overrideError ? { overrideError } : {}),
  };
}

/**
 * What the pipeline actually does under these flags. The naive baseline is dense top-k only: no
 * keyword or tag branch, no rerank, no section hierarchy, no sufficiency check, no verifier and no
 * evidence screening. USE_FRAME_EVIDENCE still applies.
 */
export function effectiveRagExperimentFlags(
  flags: RagExperimentFlags,
): RagExperimentFlags {
  if (!flags.NAIVE_RAG) return flags;
  return {
    ...flags,
    USE_VECTOR_BRANCH: true,
    USE_KEYWORD_BRANCH: false,
    USE_TAG_BRANCH: false,
    USE_RERANKER: false,
    USE_SECTION_SUMMARIES: false,
    USE_SUFFICIENCY_CHECK: false,
    USE_VERIFIER: false,
    USE_EVIDENCE_GUARDRAIL: false,
  };
}

/** Convex weights scaled to sum to 1. */
export function normalizedConvexWeights(w: RagConvexWeights): RagConvexWeights {
  const sum = w.vector + w.keyword + w.tag;
  return { vector: w.vector / sum, keyword: w.keyword / sum, tag: w.tag / sum };
}

/** Retrieval options sent to the index: only what differs from the default SQL path. */
export interface RagRetrievalFlagsForIndex {
  fusionMode: RagFusionMode;
  rrfK: number;
  convexWeights: RagConvexWeights;
}

export function toIndexFusionOptions(
  flags: RagExperimentFlags,
): RagRetrievalFlagsForIndex | undefined {
  const d = DEFAULT_RAG_EXPERIMENT_FLAGS;
  // Weights only matter in convex mode, so rrf with the default k is the unchanged SQL path.
  if (flags.FUSION_MODE === d.FUSION_MODE && flags.RRF_K === d.RRF_K) {
    return undefined;
  }
  return {
    fusionMode: flags.FUSION_MODE,
    rrfK: flags.RRF_K,
    convexWeights: normalizedConvexWeights(flags.CONVEX_WEIGHTS),
  };
}

/** The keyword query mode to send to the index: absent for the default, so the request is unchanged. */
export function toIndexKeywordQueryMode(
  flags: RagExperimentFlags,
): RagKeywordQueryMode | undefined {
  return flags.KEYWORD_QUERY_MODE ===
    DEFAULT_RAG_EXPERIMENT_FLAGS.KEYWORD_QUERY_MODE
    ? undefined
    : flags.KEYWORD_QUERY_MODE;
}
