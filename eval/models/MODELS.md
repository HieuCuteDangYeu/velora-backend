# Goal 12: audit of the model comparisons, and the re-measurements the audit called for

Branch `paper/models` (from `paper/hls`). No production change: side indexes and per-request overrides only. Prompts, Judge v2.4, nuggets and datasets are frozen (`node eval/freeze.cjs --check`). Held-out text is not in git.

Runs (all under `eval/results/models/`): `20261217T0030Z` (audit, no model calls), `20261217T0430Z-answers` (answer-model supplement), `20261217T0130Z-retrieval` (embedding and reranker supplement). Reproduce: see the last section.

## 0. Two facts to settle first

**Which model drafted the answers in the 4b replay: Llama 3.3 70B on Cloudflare Workers AI, not the local Gemma.** Evidence:
1. **Configuration.** `eval/results/gen_ablation/20261209T163918Z/production-settings.json` records, from the environment the replay worker was started with, `AI_CLOUDFLARE_LLM_ENABLED=true`, `AI_CLOUDFLARE_LLM_ROLES=ANSWER`, `AI_CLOUDFLARE_LLM_JSON_SCHEMA=true`, `AI_CLOUDFLARE_LLM_MODEL=@cf/meta/llama-3.3-70b-instruct-fp8-fast` (the manifest repeats it as `models.hostedAnswer`; the harness builds that field from the worker's env, it is not hard-coded). The manifest's `AI_ANSWER_MODEL: gemma4:e2b-it-qat` is the local fallback value of the same role.
2. **Routing.** `hybrid-structured-llm.adapter.ts` sends the roles listed in `AI_CLOUDFLARE_LLM_ROLES` to `AI_CLOUDFLARE_LLM_MODEL` and falls back to Ollama on any failure. The 4b harness did not record per-call fallbacks, so the configuration shows what was asked for, not that every call succeeded.
3. **Per-case fingerprint (new).** For the 50 cases that have a draft step in 4b and in all four new arms (`20261217T0430Z-answers/step0_4b_answer_model.csv`, aggregates only): 4b's draft step took a median 14.1 s and its answers had a median length of 294 characters; the new Llama 3.3 70B arm 15.2 s and 301 characters, Scout 10.4 s and 335, gpt-oss-120b 9.9 s and 497, local Gemma 7.0 s and 435. The correlation of each case's answer length in 4b with the same case in a new arm is 0.96 for the 70B and 0.64 to 0.69 for the other three. The 4b answers therefore came from the 70B. (An earlier reading, "the `draftAnswerNode` median in 4b was 4.9 s", mixed cases that have no draft step with cases that do and is not evidence; it is dropped.) The new replay records every hosted call (model, tokens, neurons) and none fell back to the local model.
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

## 2. Supplements

The audit found no valid comparison of the answer model and none at all of the embedding and reranker models, so both were measured. Everything is a side run: no production setting, index or model was changed. The hosted calls went to the Cloudflare Workers AI paid account; nothing was loaded onto the production Ollama server beyond its normal `gemma4:e2b-it-qat`.

### 2a. Answer models (`20261217T0430Z-answers`)

**Design.** The 4b fixture replay (real LangGraph answer workflow, retrieval replayed from fixtures, everything but the ANSWER role on local `gemma4:e2b-it-qat`) on its 68 content and 24 abstention cases, run for four ANSWER models: Llama 3.3 70B (fp8, production; rerun for cost and contemporaneity, the 4b run is the cross-check), Llama 4 Scout 17B-16E, gpt-oss-120b (added because audit 1e is not valid; `reasoning_effort` low) and the local Gemma 4 E2B (hosted routing switched off). Each in the configurations `full` and `no_sufficiency_check`; one run per arm. Scoring: Judge v2.4 (claude-haiku-4-5-20251001, temperature 0) with the frozen heldout-68 nuggets. Tests: video-level bootstrap and sign-flip (McNemar for the two refusal rates), Holm over the three models within a configuration and metric (model against 70B) and over the four models within a metric (sufficiency effect), seed 20261217. Prices: Cloudflare Workers AI pricing page, https://developers.cloudflare.com/workers-ai/platform/pricing/, read 2026-12-17.

**Checks.** The 70B rerun reproduces 4b: combined 0.858 against 0.843 (inside 4b's three-run interval 0.797 to 0.884), nugget recall 0.759 against 0.762, abstention recall 24/24 in both, and the same sufficiency drop (0.701 against 0.724). Every arm has 184 of 184 items `ok`, 0 hosted fallbacks to the local model and 0 empty hosted replies; token-based and neuron-based costs agree to 0.1%. The build under test (`c75847fc3ea7bef6`) differs from 4b's (`ba0553d1c5226a62`) only by the NAIVE_RAG route fix and the `KEYWORD_QUERY_MODE` flag with its default unchanged, neither on the `full` or `no_sufficiency_check` path. In `full`, the 18 quote and multi-source questions are answered without the drafting model (no draft step), so the models differ on 50 of the 68.

| model | sufficiency check | combined [95% CI] | nugget recall | faithfulness | false abstention | abstention recall | answer chars (median) | latency p50 / p95 (s) | USD per 1,000 drafted answers |
|---|---|---|---|---|---|---|---|---|---|
| Llama 3.3 70B (production) | on | 0.858 [0.82, 0.89] | 0.759 [0.70, 0.82] | 0.971 | 1/68 | 24/24 | 296 | 15.5 / 28.9 | 2.19 |
| Llama 3.3 70B (production) | off | 0.701 [0.65, 0.75] | 0.621 [0.56, 0.68] | 0.870 | 0/68 | 0/24 | 228 | 16.8 / 30.1 | 1.79 |
| Llama 4 Scout | on | 0.862 [0.82, 0.90] | 0.789 [0.73, 0.85] | 0.964 | 2/68 | 24/24 | 325 | 16.1 / 30.9 | 1.27 |
| Llama 4 Scout | off | 0.860 [0.80, 0.91] | 0.790 [0.72, 0.85] | 0.944 | 0/68 | 0/24 | 334 | 18.9 / 44.3 | 1.15 |
| gpt-oss-120b (effort low) | on | 0.900 [0.85, 0.94] | 0.869 [0.81, 0.92] | 0.945 | 1/68 | 24/24 | 484 | 14.6 / 51.0 | 2.19 |
| gpt-oss-120b (effort low) | off | 0.916 [0.87, 0.95] | 0.883 [0.82, 0.93] | 0.949 | 0/68 | 0/24 | 508 | 16.0 / 41.0 | 1.90 |
| Gemma 4 E2B (local) | on | 0.883 [0.84, 0.92] | 0.822 [0.77, 0.87] | 0.959 | 1/68 | 24/24 | 422 | 11.7 / 22.5 | no price (local) |
| Gemma 4 E2B (local) | off | 0.838 [0.79, 0.89] | 0.769 [0.70, 0.84] | 0.948 | 0/68 | 0/24 | 350 | 11.1 / 29.9 | no price (local) |

Cost is per 1,000 questions that reached the hosted answer call, at list prices (70B, Scout and gpt-oss-120b use 4,668, 3,778 and 4,008 prompt and 363, 291 and 1,043 completion tokens per answer; gpt-oss spends about three times the completion tokens on reasoning even at effort low). Latency is the case wall time in the replay, from one run per arm made at different times, partly while the retrieval supplement used the CPU.

Paired tests against Llama 3.3 70B and the sufficiency effect (combined, nugget recall and faithfulness; the full set including the two refusal rates is `answer_contrasts.csv`):

| contrast | config | metric | diff [95% CI] | Holm p | MDE | significant |
|---|---|---|---|---|---|---|
| scout vs 70B | full | combined | 0.004 [-0.022, 0.026] | 0.750 | 0.034 | no |
| scout vs 70B | full | nugget recall | 0.029 [-0.001, 0.059] | 0.088 | 0.048 | no |
| scout vs 70B | full | faithfulness | -0.007 [-0.026, 0.010] | 1.000 | 0.048 | no |
| gpt_oss_120b vs 70B | full | combined | 0.042 [0.007, 0.071] | 0.083 | 0.079 | no |
| gpt_oss_120b vs 70B | full | nugget recall | 0.110 [0.074, 0.148] | 0.000 | 0.060 | yes |
| gpt_oss_120b vs 70B | full | faithfulness | -0.026 [-0.080, 0.010] | 1.000 | 0.133 | no |
| gemma_e2b vs 70B | full | combined | 0.025 [-0.000, 0.049] | 0.127 | 0.041 | no |
| gemma_e2b vs 70B | full | nugget recall | 0.062 [0.035, 0.090] | 0.001 | 0.041 | yes |
| gemma_e2b vs 70B | full | faithfulness | -0.012 [-0.053, 0.021] | 1.000 | 0.064 | no |
| scout vs 70B | check off | combined | 0.159 [0.094, 0.214] | 0.001 | 0.092 | yes |
| scout vs 70B | check off | nugget recall | 0.169 [0.116, 0.219] | 0.000 | 0.078 | yes |
| scout vs 70B | check off | faithfulness | 0.072 [0.007, 0.130] | 0.105 | 0.078 | no |
| gpt_oss_120b vs 70B | check off | combined | 0.215 [0.150, 0.267] | 0.001 | 0.121 | yes |
| gpt_oss_120b vs 70B | check off | nugget recall | 0.262 [0.200, 0.313] | 0.000 | 0.095 | yes |
| gpt_oss_120b vs 70B | check off | faithfulness | 0.075 [0.003, 0.137] | 0.105 | 0.142 | no |
| gemma_e2b vs 70B | check off | combined | 0.137 [0.078, 0.200] | 0.001 | 0.093 | yes |
| gemma_e2b vs 70B | check off | nugget recall | 0.148 [0.085, 0.211] | 0.000 | 0.098 | yes |
| gemma_e2b vs 70B | check off | faithfulness | 0.078 [0.012, 0.138] | 0.105 | 0.071 | no |
| llama33_70b: no_sufficiency_check vs full | off vs on | combined | -0.157 [-0.207, -0.102] | 0.001 | 0.086 | yes |
| llama33_70b: no_sufficiency_check vs full | off vs on | nugget recall | -0.138 [-0.187, -0.084] | 0.001 | 0.078 | yes |
| llama33_70b: no_sufficiency_check vs full | off vs on | faithfulness | -0.102 [-0.160, -0.041] | 0.031 | 0.084 | yes |
| scout: no_sufficiency_check vs full | off vs on | combined | -0.002 [-0.048, 0.042] | 1.000 | 0.076 | no |
| scout: no_sufficiency_check vs full | off vs on | nugget recall | 0.002 [-0.041, 0.049] | 1.000 | 0.071 | no |
| scout: no_sufficiency_check vs full | off vs on | faithfulness | -0.021 [-0.072, 0.015] | 1.000 | 0.088 | no |
| gpt_oss_120b: no_sufficiency_check vs full | off vs on | combined | 0.016 [-0.035, 0.065] | 1.000 | 0.086 | no |
| gpt_oss_120b: no_sufficiency_check vs full | off vs on | nugget recall | 0.014 [-0.041, 0.063] | 1.000 | 0.082 | no |
| gpt_oss_120b: no_sufficiency_check vs full | off vs on | faithfulness | 0.003 [-0.051, 0.051] | 1.000 | 0.096 | no |
| gemma_e2b: no_sufficiency_check vs full | off vs on | combined | -0.045 [-0.095, 0.003] | 0.363 | 0.077 | no |
| gemma_e2b: no_sufficiency_check vs full | off vs on | nugget recall | -0.052 [-0.107, 0.003] | 0.294 | 0.077 | no |
| gemma_e2b: no_sufficiency_check vs full | off vs on | faithfulness | -0.010 [-0.059, 0.037] | 1.000 | 0.086 | no |


Where the 70B loses without the check (per answer type, combined score): all 12 multimodal questions end in the workflow's fixed fallback reply (0.74 with the check, 0.00 without; two hosted calls each: the draft and its retry). Scout, gpt-oss-120b and Gemma score 0.83 to 0.93 on the same questions. The 4b ablation's `no_sufficiency_check` loss (-0.119) is the same effect: in its per-item files 11 of the 12 multimodal questions ended in `FAILURE_FALLBACK` without the check (12 of 12 in this rerun). The mechanism (a draft rejected for not citing every required evidence type, retried once, then the fixed reply, as the 4b notes describe for the NAIVE_RAG route) is the one the trace shows (`finalizationMode FAILURE_FALLBACK`, `finalFailureSource WORKFLOW`) but it was not traced draft by draft.

**Plain reading.** With the sufficiency check on, Scout is indistinguishable from the production 70B at about 58% of its price, gpt-oss-120b is somewhat better (higher nugget recall, combined +0.042 with Holm p just above 0.05) at the same price because of its reasoning tokens, and the free local Gemma 4 E2B is not distinguishable on the combined score (its higher nugget recall comes with answers about 40% longer). The check is needed for refusals in every model and for quality only with the 70B.

**Paper sentences (exact text from `PAPER-UPDATE.md`).**

**Answer model (T12, T12B).** "We replayed the production answer workflow on 68 held-out content questions and 24 questions that have no answer in the video, changing only the model that drafts the answer. Llama 3.3 70B, the production model, scored 0.858 combined and 0.759 nugget recall. Llama 4 Scout was indistinguishable from it (combined +0.004 [-0.022, +0.026], Holm p 0.75) at 1.27 dollars per 1,000 drafted answers against 2.19. gpt-oss-120b (reasoning effort low) had higher nugget recall (+0.110 [+0.074, +0.148], Holm p below 0.001) and a combined score +0.042 [+0.007, +0.071] above the 70B (Holm p 0.08) at 2.19 dollars per 1,000. With the sufficiency check on, all four models refused every one of the 24 unanswerable questions (24 of 24)."

**Sufficiency check (T12C).** "Switching the sufficiency check off lowered the combined score of Llama 3.3 70B by 0.157 (Holm p 0.001), as in the generation ablation, because 12 content questions (all the multimodal ones) ended in the workflow's fixed fallback reply after its drafts failed the evidence contract; Scout (1 such question), gpt-oss-120b (0) and Gemma (3) did not lose quality (Scout -0.002 [-0.048, +0.042], gpt-oss-120b +0.016 [-0.035, +0.065], Gemma -0.045 [-0.095, +0.003]). In every model the check is what produces the refusals: without it abstention recall fell by 1.00, from all 24 to none."

**Local Gemma 4 E2B as the answer model (T12, T12B).** "Drafting the answer on the local Gemma 4 E2B, which is free to call, was not worse than the 70B in this replay: combined 0.883 against 0.858 (difference +0.025 [-0.000, +0.049], Holm p 0.13), faithfulness 0.959 against 0.971 (-0.012 [-0.053, +0.021]), the same refusals, and a median case latency of 11.7 s against 15.5 s. Its nugget recall was higher (+0.062 [+0.035, +0.090], Holm p 0.001), but its answers are longer (median 422 against 296 characters) and nugget recall rewards length. The replay holds retrieval fixed and uses the generation ablation's held-out questions (25 videos); it does not cover the long-range chapter and range questions on which the development runs found the larger models ahead (T12D), so it does not show that the local model suffices there."

**What this does not show.** The replay holds retrieval fixed and uses the paper's held-out questions; it does not contain the long-video chapter and range questions of the development comparisons, where Scout and the 70B were ahead of the local model. No valid test of the models on those questions exists (audit 1b and 1e are development history only). One run per arm; the 9B repeats of the 4b replay (three runs of the 70B) put the run-to-run range of the mean combined score at 0.007 with the check on and 0.029 with it off, and the 70B rerun here is within 0.015 of 4b, so a difference of a few hundredths between two single runs (Scout, gpt-oss and Gemma against the 70B on combined) is within what one more run could change, while the nugget-recall and sufficiency effects are larger.

### 2b. Embedding and reranker models (`20261217T0130Z-retrieval`)

**Design.** The retrieval-ablation run-b protocol (242 questions, 22 videos, scopes one reel, mixed:4 and the whole library; a hit is a chunk of the gold reel that overlaps the gold interval by at least min(5 s, 30% of its length)) with only the model changed. Side indexes (no production index, bucket or setting was touched): the text of every active chunk of the live index (4,625 chunks of 315 reels; the `retrievalText` production embeds) was read read-only from the homelab index database over SSH, embedded on this laptop in Hugging Face text-embeddings-inference (CPU, float32, digest in the manifest) and ranked by cosine similarity in plain Python. Models: BGE-M3 against multilingual-e5-large (with its `query: ` and `passage: ` prefixes); rerankers on the top 12 of the BGE-M3 dense list: mMARCO MiniLM-L12 (production), bge-reranker-v2-m3 and no reranker. Metrics MRR, Recall@5, top-1 IoU; tests as above, Holm over the contrasts and metrics of a group within a scope, MDE at 80% power. The side index reproduces production: for the 484 reel and mixed:4 question lists the BGE-M3 top-1 equals the saved production dense top-1 in all of them (top-5 overlap 99.7%). The 242 questions are all used (no weights are tuned, so there is no dev/test split). Side indexes, the servers and the downloaded weights were deleted afterwards.

**Deviation from run b.** Dense ranking only, no keyword or tag branch and no fusion: Goal 2b found the keyword branch never fires on whole questions and fusion did not beat dense, and an e5 keyword branch would be the same code. So the "no reranker" row is the dense order, not run b's fused order.

| scope | ranking | MRR [95% CI] | R@5 [95% CI] | IoU [95% CI] |
|---|---|---|---|---|
| one reel | dense_bge_m3 | 0.656 [0.60, 0.71] | 0.798 [0.74, 0.85] | 0.236 [0.19, 0.28] |
| one reel | dense_e5_large | 0.638 [0.59, 0.69] | 0.752 [0.69, 0.81] | 0.244 [0.21, 0.29] |
| one reel | dense_bge_m3__mmarco | 0.678 [0.62, 0.73] | 0.785 [0.72, 0.85] | 0.266 [0.22, 0.31] |
| one reel | dense_bge_m3__bge_reranker | 0.746 [0.69, 0.80] | 0.839 [0.78, 0.90] | 0.314 [0.26, 0.37] |
| mixed (gold + up to 4 reels) | dense_bge_m3 | 0.604 [0.54, 0.66] | 0.736 [0.68, 0.79] | 0.223 [0.18, 0.27] |
| mixed (gold + up to 4 reels) | dense_e5_large | 0.575 [0.51, 0.63] | 0.678 [0.60, 0.75] | 0.229 [0.19, 0.27] |
| mixed (gold + up to 4 reels) | dense_bge_m3__mmarco | 0.614 [0.55, 0.67] | 0.719 [0.66, 0.78] | 0.245 [0.20, 0.30] |
| mixed (gold + up to 4 reels) | dense_bge_m3__bge_reranker | 0.694 [0.64, 0.74] | 0.748 [0.69, 0.80] | 0.294 [0.25, 0.34] |
| whole library | dense_bge_m3 | 0.490 [0.43, 0.55] | 0.657 [0.59, 0.72] | 0.174 [0.13, 0.23] |
| whole library | dense_e5_large | 0.455 [0.38, 0.53] | 0.583 [0.49, 0.67] | 0.174 [0.14, 0.22] |
| whole library | dense_bge_m3__mmarco | 0.489 [0.43, 0.55] | 0.620 [0.55, 0.68] | 0.184 [0.14, 0.23] |
| whole library | dense_bge_m3__bge_reranker | 0.585 [0.53, 0.64] | 0.674 [0.60, 0.73] | 0.237 [0.20, 0.28] |

| scope | contrast | metric | diff [95% CI] | Holm p | MDE | significant |
|---|---|---|---|---|---|---|
| one reel | multilingual-e5-large vs BGE-M3 (dense, no reranker) | MRR | -0.018 [-0.064, 0.026] | 0.924 | 0.072 | no |
| one reel | multilingual-e5-large vs BGE-M3 (dense, no reranker) | R@5 | -0.045 [-0.093, 0.000] | 0.363 | 0.082 | no |
| one reel | multilingual-e5-large vs BGE-M3 (dense, no reranker) | IoU | 0.008 [-0.029, 0.041] | 0.924 | 0.069 | no |
| mixed (gold + up to 4 reels) | multilingual-e5-large vs BGE-M3 (dense, no reranker) | MRR | -0.029 [-0.069, 0.010] | 0.360 | 0.074 | no |
| mixed (gold + up to 4 reels) | multilingual-e5-large vs BGE-M3 (dense, no reranker) | R@5 | -0.058 [-0.107, -0.006] | 0.231 | 0.089 | no |
| mixed (gold + up to 4 reels) | multilingual-e5-large vs BGE-M3 (dense, no reranker) | IoU | 0.006 [-0.030, 0.037] | 0.725 | 0.068 | no |
| whole library | multilingual-e5-large vs BGE-M3 (dense, no reranker) | MRR | -0.036 [-0.083, 0.010] | 0.342 | 0.076 | no |
| whole library | multilingual-e5-large vs BGE-M3 (dense, no reranker) | R@5 | -0.074 [-0.128, -0.025] | 0.070 | 0.064 | no |
| whole library | multilingual-e5-large vs BGE-M3 (dense, no reranker) | IoU | 0.001 [-0.035, 0.038] | 0.966 | 0.078 | no |
| one reel | mMARCO MiniLM vs no reranker | MRR | 0.022 [-0.010, 0.053] | 0.407 | 0.051 | no |
| one reel | mMARCO MiniLM vs no reranker | R@5 | -0.012 [-0.046, 0.022] | 0.656 | 0.056 | no |
| one reel | mMARCO MiniLM vs no reranker | IoU | 0.030 [0.003, 0.058] | 0.157 | 0.060 | no |
| mixed (gold + up to 4 reels) | mMARCO MiniLM vs no reranker | MRR | 0.010 [-0.023, 0.043] | 1.000 | 0.054 | no |
| mixed (gold + up to 4 reels) | mMARCO MiniLM vs no reranker | R@5 | -0.017 [-0.053, 0.018] | 1.000 | 0.064 | no |
| mixed (gold + up to 4 reels) | mMARCO MiniLM vs no reranker | IoU | 0.022 [-0.003, 0.047] | 0.433 | 0.055 | no |
| whole library | mMARCO MiniLM vs no reranker | MRR | -0.002 [-0.038, 0.028] | 0.916 | 0.068 | no |
| whole library | mMARCO MiniLM vs no reranker | R@5 | -0.037 [-0.075, -0.004] | 0.469 | 0.045 | no |
| whole library | mMARCO MiniLM vs no reranker | IoU | 0.011 [-0.018, 0.038] | 0.898 | 0.059 | no |
| one reel | bge-reranker-v2-m3 vs no reranker | MRR | 0.090 [0.062, 0.118] | 0.002 | 0.049 | yes |
| one reel | bge-reranker-v2-m3 vs no reranker | R@5 | 0.041 [0.012, 0.071] | 0.156 | 0.052 | no |
| one reel | bge-reranker-v2-m3 vs no reranker | IoU | 0.078 [0.048, 0.107] | 0.003 | 0.049 | yes |
| mixed (gold + up to 4 reels) | bge-reranker-v2-m3 vs no reranker | MRR | 0.090 [0.060, 0.119] | 0.002 | 0.051 | yes |
| mixed (gold + up to 4 reels) | bge-reranker-v2-m3 vs no reranker | R@5 | 0.012 [-0.005, 0.035] | 1.000 | 0.028 | no |
| mixed (gold + up to 4 reels) | bge-reranker-v2-m3 vs no reranker | IoU | 0.071 [0.042, 0.095] | 0.005 | 0.057 | yes |
| whole library | bge-reranker-v2-m3 vs no reranker | MRR | 0.095 [0.067, 0.123] | 0.001 | 0.054 | yes |
| whole library | bge-reranker-v2-m3 vs no reranker | R@5 | 0.017 [0.004, 0.032] | 0.469 | 0.020 | no |
| whole library | bge-reranker-v2-m3 vs no reranker | IoU | 0.064 [0.037, 0.092] | 0.005 | 0.066 | yes |
| one reel | bge-reranker-v2-m3 vs mMARCO MiniLM | MRR | 0.068 [0.040, 0.096] | 0.005 | 0.048 | yes |
| one reel | bge-reranker-v2-m3 vs mMARCO MiniLM | R@5 | 0.054 [0.019, 0.092] | 0.117 | 0.063 | no |
| one reel | bge-reranker-v2-m3 vs mMARCO MiniLM | IoU | 0.048 [0.016, 0.080] | 0.041 | 0.066 | yes |
| mixed (gold + up to 4 reels) | bge-reranker-v2-m3 vs mMARCO MiniLM | MRR | 0.080 [0.049, 0.112] | 0.002 | 0.052 | yes |
| mixed (gold + up to 4 reels) | bge-reranker-v2-m3 vs mMARCO MiniLM | R@5 | 0.029 [0.005, 0.056] | 0.312 | 0.056 | no |
| mixed (gold + up to 4 reels) | bge-reranker-v2-m3 vs mMARCO MiniLM | IoU | 0.049 [0.022, 0.075] | 0.016 | 0.062 | yes |
| whole library | bge-reranker-v2-m3 vs mMARCO MiniLM | MRR | 0.097 [0.059, 0.140] | 0.001 | 0.078 | yes |
| whole library | bge-reranker-v2-m3 vs mMARCO MiniLM | R@5 | 0.054 [0.022, 0.095] | 0.039 | 0.046 | yes |
| whole library | bge-reranker-v2-m3 vs mMARCO MiniLM | IoU | 0.053 [0.025, 0.083] | 0.013 | 0.067 | yes |

Size, speed and request latency (idle machine, four CPU cores, one request at a time after five warm-up requests; the laptop is not the production arm64 host, so only the ratios carry over):

| model | role | index MB | dims | chunks/s | p50 ms | p95 ms |
|---|---|---|---|---|---|---|
| BAAI/bge-m3 | embedding | 18.1 | 1024 | 1.53 | 80 (one query) | 127 |
| intfloat/multilingual-e5-large | embedding | 18.1 | 1024 | 1.56 | 84 (one query) | 121 |
| cross-encoder/mmarco-mMiniLMv2-L12-H384-v1 | reranker | - | - | - | 435 (12 passages) | 547 |
| BAAI/bge-reranker-v2-m3 | reranker | - | - | - | 7779 (12 passages) | 8549 |


**Plain reading.** BGE-M3 is not beaten by multilingual-e5-large (no contrast is significant; e5's Recall@5 is lower by 0.05 to 0.07), so the embedding choice stands, now on a measurement rather than on desk reasoning. The reranker the system runs today, mMARCO MiniLM, does not improve on the dense order in any scope, while bge-reranker-v2-m3 raises MRR by about 0.09 everywhere (Holm p at most 0.002) and top-1 IoU by 0.06 to 0.08, at 18 times the latency on a CPU (7.8 s against 0.43 s for 12 passages), which would need a GPU or a smaller candidate set.

**Paper sentences (exact text from `PAPER-UPDATE.md`).**

**Embedding model (T13, T13B).** "On the retrieval protocol with only the embedding model changed (side indexes over the 4,625 chunks of the 315 indexed reels, dense ranking), multilingual-e5-large did not beat BGE-M3, the production model: MRR -0.018 [-0.064, +0.026] within one reel and -0.036 [-0.083, +0.010] over the whole library, Recall@5 -0.074 [-0.128, -0.025] over the whole library (Holm p 0.070); no embedding contrast is significant after Holm correction."

**Reranker (T13, T13B, T13C).** "Re-ranking the top 12 BGE-M3 candidates with the production reranker (mMARCO MiniLM) did not improve ranking over the dense order: the MRR difference was +0.022 [-0.010, +0.053] within a reel, +0.010 [-0.023, +0.043] in mixed scope and -0.002 [-0.038, +0.028] over the whole library, none significant. bge-reranker-v2-m3 raised MRR by +0.090 [+0.062, +0.118], +0.090 [+0.060, +0.119] and +0.095 [+0.067, +0.123] (Holm p at most 0.002), at a median 7.8 s for the 12 passages of one question on four CPU cores of a laptop, against 0.43 s for mMARCO."

**What this does not show.** Whether bge-reranker-v2-m3 helps the live system (its gain is measured on the dense candidate list, without the keyword and tag branches; it would add seconds per query on CPU); the 242 questions come from 22 videos, so effects below the MDE (about 0.05 to 0.08 here) cannot be detected.

### 2c. The development comparisons, in one sentence for the paper

**One sentence for the text.** "Earlier in the project the answer model was compared by hand-run experiments in November 2026 (a hosted gateway, Llama 4 Scout, Llama 3.3 70B and gpt-oss-120b against the local Gemma); each arm was run once, at a different time and on a different build, scored by a different judge on questions on which the local model's prompts had been tuned, so we treat them as development history and base the model choice on the replay in Table T12, which changes only the model."

## 3. Reproduce

One command from the saved files: `eval/models/reproduce` (the three analyses with `--check`, then `eval/paper/build --check`). The steps it runs:

```
# audit (needs .benchmarks, only for the extract step): scores-only extracts are committed
python3 -B eval/models/audit.py analyze eval/results/models/20261217T0030Z --check
# answer-model replay: the committed answer_rows.csv is enough
python3 -B eval/models/answer_models.py analyze eval/results/models/20261217T0430Z-answers --check
# retrieval models: the committed rankings and scores are enough
python3 -B eval/models/retrieval_models.py analyze eval/results/models/20261217T0130Z-retrieval --check
# tables and text
eval/paper/build && eval/paper/build --check
python3 -B -m unittest discover -s eval/paper -p 'test_*.py'
for t in audit answer_models retrieval_lib; do (cd eval/models && python3 -B -m unittest test_$t); done
node eval/freeze.cjs --check
```
Generating the replays again needs the held-out nuggets (git-ignored), the frozen fixtures, the Cloudflare credentials and the local Ollama: `node eval/gen_ablation/runner.cjs generate --goal models --types answer-models --configs full,no_sufficiency_check --label <arm> --env-overrides '<json>' --env-file <env>` per arm (overrides in each arm's `manifest.json`), then `score.cjs --nuggets heldout-68` and `answer_models.py collect`. The retrieval supplement needs read access to the chunk text of the index (not stored) and the three TEI model images; the commands are in the docstring of `retrieval_models.py`.

Held-out material: the per-item generation and score runs of the four arms are in the private archive `~/Documents/velora-eval-archives/models_goal12_per_item.tar.gz` (sha256 in `20261217T0430Z-answers/ARCHIVE.sha256`), outside the repository. The committed folders hold scores, ids, timings and token counts only; `test_build.py` scans them for held-out text.

## 4. Things done on the way that a reader should know

- `eval/paper/checks.py`: the held-out reference scan now keeps only natural-language strings (a space in the text). It used to treat the judge's model ID in the nuggets file as held-out text, which made every build on a machine that has the nuggets fail on the table that names the judge.
- `scripts/ops/rag-coverage-worker.cjs` and `eval/gen_ablation/{lib,runner}.cjs` gained per-call hosted-usage capture, `--types`, `--env-overrides` (secrets and database names are refused) and `--label`; they change nothing a replay computes.
- Judge scoring hit the Claude usage limit twice and was resumed; the resumed items are scored once.
