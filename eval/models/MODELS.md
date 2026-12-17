# Goal 12: audit of the model comparisons, and the re-measurements the audit called for

Branch `paper/models` (from `paper/hls`). No production change: side indexes and per-request overrides only. Prompts, Judge v2.4, nuggets and datasets are frozen (`node eval/freeze.cjs --check`). Held-out text is not in git.

Runs (all under `eval/results/models/`): `20261217T0030Z` (audit, no model calls), `20261217T0430Z-answers` (answer-model supplement), `20261217T0130Z-retrieval` (embedding and reranker supplement). Reproduce: see the last section.

## 0. Two facts to settle first

**Which model drafted the answers in the 4b replay: Llama 3.3 70B on Cloudflare Workers AI, not the local Gemma.** Evidence:
1. `eval/results/gen_ablation/20261209T163918Z/manifest.json` records `models.hostedAnswer = {model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", roles: "ANSWER", jsonSchema: true}` and `production-settings.json` records `AI_CLOUDFLARE_LLM_ENABLED=true`, `AI_CLOUDFLARE_LLM_ROLES=ANSWER`, `AI_CLOUDFLARE_LLM_MODEL` = that model.
2. `hybrid-structured-llm.adapter.ts` sends the roles listed in `AI_CLOUDFLARE_LLM_ROLES` to `AI_CLOUDFLARE_LLM_MODEL` and falls back to Ollama on any failure. The manifest's `AI_ANSWER_MODEL: gemma4:e2b-it-qat` is the local fallback value of the same setting, not what served the role.
3. The `draftAnswerNode` median in the `full` configuration was 4.9 s (p95 18.5 s), which a 4.6B local model on this laptop does not reach for a full answer. The new replay of the same arm (below) records every ANSWER call (model, tokens, neurons) and none fell back to the local model.
Everything else in that replay (router, planner, sufficiency, verifier, citation) ran on local `gemma4:e2b-it-qat`; retrieval was replayed from fixtures.

**How many requests the local Ollama model serves at once in production: two.** `OLLAMA_NUM_PARALLEL=2` is in the live container environment (`docker inspect velora-gemma4`), in the server log (`OLLAMA_NUM_PARALLEL:2`, context 8192 = 2 x 4096), in `scripts/deploy/model-host-ollama` (default 2) and in `docs/model-host.md`. It has been 2 since commit b1c54833 (2026-11-26). The paper and the report say one request at a time (report chapters 1, 3, 6a, 7 and `eval_full`; a comment in `in-process-chat-admission.adapter.ts`); that is stale, and so is the "roughly 15 chat turns a minute" cap derived under it. `PAPER-UPDATE.md` carries the correction.

## 1. Audit of the development comparisons

Source for all of them: `docs/rag-diverse-benchmark-2026-11-19.md` and the git-ignored per-row files `.benchmarks/diverse-e2e-*.json`. Per-row scores (no question, answer or evidence text) are extracted into `20261217T0030Z/rows/*.csv` with the sha256 of each source file (`sources.json`); `audit.py analyze` recomputes everything from those. Statistics: video-level bootstrap (2,000 resamples) and sign-flip test (10,000; exact when at most 16 videos differ), McNemar for the 0/1 "judged correct" rows, Holm within each comparison, seed 20261217.

Facts that hold for every row of the audit:
- **Judge.** All development files carry `claude-haiku-5-5`, not Judge v2.4 (`claude-haiku-4-5-20251001`, temperature 0). Scores are on a different scale and judge.
- **Tuning.** The answer, sufficiency and verifier prompts were tuned on the small local model against these same benchmark rows (the diverse benchmark has its own 24 dev / 8 held-out split inside the 32-row subsets; none of it is the paper's frozen held-out set). Nothing was tuned for the larger models, so any tuning bias favours the local arm.
- **Arms ran at different times, on different builds,** with deploys in between (the document says so run by run). No arm was run concurrently with its comparator.
- **Build and index state per arm** are only in the document's prose, not in the per-row files.

| | Comparison | Source and sample | Problems | Verdict | Recomputed (factual score, difference with 95% video CI; sign-flip p; Holm p) |
|---|---|---|---|---|---|
| a | Muse against local e2b, ANSWER and SUFFICIENCY | `diverse-e2e-10-muse` against the document's baseline `diverse-e2e-5-bare-fixed`; 32 rows, 8 videos | The baseline is an older build (11-22) and a different, larger run (143 rows). The document's "timestamp 0.36, 2 of 8" baseline is not in the file (file: 0.25, 0 of 8); the detail and chapter figures match. Against local runs made the same day the difference is nil. Muse was removed on 2026-11-24 and cannot be re-run. | **INVALID** as a model comparison: the claimed gain comes from a non-concurrent baseline | against the 11-22 baseline +0.083 [+0.005, +0.181], p 0.156; against the contemporaneous local runs (`17-full`, `22-final`) -0.015 [-0.130, +0.099], p 0.835 and -0.031 [-0.115, +0.072], p 0.562 |
| b1 | Scout against local, ANSWER and SUFFICIENCY | `diverse-e2e-26-cfscout` against `22-final`; 32 rows | Numbers match the document. Five Scout turns fell back to local after Cloudflare 429s. Timestamp rows collapse (the larger model's sufficiency verdict refused them). Baseline is a non-concurrent run. | **USABLE AS DEVELOPMENT HISTORY ONLY** | -0.100 [-0.246, +0.051], p 0.312; timestamp -0.535 [-0.746, -0.294], p 0.031, Holm 0.125 |
| b2 | Scout ANSWER only against local | `28-cfanswer` against `22-final`; 31 rows judged | Same row set, non-concurrent baseline, small n. | **USABLE AS DEVELOPMENT HISTORY ONLY** | +0.088 [+0.013, +0.172], p 0.070, Holm 0.281 (not significant) |
| b3 | Scout ANSWER only, wide check | `29-cfwide` against `22-final`; 134 comparable rows, 27 videos | Four rows unanswered right after a deploy; baseline non-concurrent; rows chosen 2 per video per type. | **USABLE AS DEVELOPMENT HISTORY ONLY** | +0.057 [+0.009, +0.109], p 0.043, Holm 0.175; detail (52 rows) +0.128 [+0.044, +0.216], Holm 0.048; chapter -0.014, timestamp +0.006, opening +0.047, none significant |
| c | Router on Scout against local (off-topic caught 64/79 json_schema, 49/79 prompt-only against 76/79; in-scope refused 0/143 in all) | `query-router-agent.scope.local.integration.spec.ts`; 222 scope rows (122 `rag-router-scope-v1`, 100 `rag-generalization-v1`; 79 off-topic) | **No per-row file**: the spec prints counts only, so no pairing, no video clustering and no re-scoring exist. The rows were used to build the scope policy and prompt (commit 4b23c46e), for the local model. | **USABLE AS DEVELOPMENT HISTORY ONLY** | McNemar from the counts alone: json_schema 76 against 64 gives exact p between 0.0005 and 0.0075 over every pairing the counts allow; prompt-only 49 gives p below 2e-6. The direction is not in doubt; the size and the cause are not recoverable. |
| d | json_schema answer runs A and B (noise check) | `33-jsonschema` and `34-jsonschema-b`, same configuration 28 minutes apart; 31 common rows | One pair cannot estimate variance. The document's means (0.563, 0.611) are on 30 rows; the 31 common rows give 0.573 and 0.620. | **VALID for the paper as a noise illustration only**, not as a model comparison | A against B -0.046 [-0.123, +0.006], p 0.242, Holm 0.968; judged correct -0.129, McNemar p 0.125 |
| e | Long-range model A/B: Scout against Llama 3.3 70B against gpt-oss-120b | chapters `78`, `80`, `82` (48 identical rows, 18 videos); ranges `77`/`79` (Scout, 32 rows), `81`, `83` (48 rows) | One run per model at different times. gpt-oss runs 82/83 predate `AI_CLOUDFLARE_LLM_EXTRA_BODY` (commit 290a3299, 11-28), so reasoning tokens may have handicapped it (9-10 of 48 refusals against 1-3). The document's range comparison mixes 32 and 48 rows. | **USABLE AS DEVELOPMENT HISTORY ONLY**; gpt-oss-120b therefore goes into the supplement | chapters: 70B against Scout +0.003 [-0.092, +0.076], p 0.963; gpt-oss against Scout -0.124 [-0.205, -0.039], p 0.031, Holm 0.093; gpt-oss against 70B -0.120 [-0.217, +0.012], p 0.152. Ranges (32 common rows): 70B against Scout -0.019 [-0.093, +0.055], p 0.651; gpt-oss against 70B (48 rows) -0.037 [-0.102, +0.054], p 0.507 |
| f | Report Table 3.7 model choices | see below | | see below | |

Table 3.7 (f), choice by choice:
- **Embeddings (BGE-M3): desk only.** `multilingual-e5` appears nowhere in the repository except citations; no run compares embedding models. Supplemented here.
- **Reranker (mMARCO MiniLM): desk only.** The qualification dataset has two cases and `rerank-variants` compares fusion weights, not rerankers. Supplemented here.
- **Transcription:** the host choice (Groq against Cloudflare `whisper-large-v3-turbo`) is measured (Goal 5c: retrieval tie, Vietnamese worse on Groq), VALID. Whisper against local tiny/base is desk only; the large-v3 against large-v3-turbo check is in the November document (n small, development).
- **Vision (Scout 0.627, Haiku 0.551, Groq Qwen 0.495, n=82):** development measurement only, with Haiku also the judge; USABLE AS DEVELOPMENT HISTORY ONLY.
- **Text (answer) model:** comparisons a to e above; no valid comparison, so the answer-model supplement is needed.

Recomputed numbers per stratum, with all 171 contrast rows, are in `20261217T0030Z/audit_contrasts.csv`; descriptive per-run figures in `audit_arms.csv`; the router bound in `audit_router.csv`.

