# gen_ablation: what each advanced-RAG step changes in the answers

Seven configurations of the production answer workflow, run on the 160 held-out v8 cases (`held_out.json`), scored with Judge v2.4
(claude-haiku-4-5-20251001, temperature 0). Nothing here is tuned; prompts, nuggets and the freeze (`paper-freeze-20261209`) are untouched.

| Config | Switch | Notes |
|---|---|---|
| `full` | none | production defaults |
| `naive_rag` | `NAIVE_RAG` | dense top-8, draft, citations; no router, planner, rerank, sufficiency, verifier, evidence screening |
| `no_verifier` | `USE_VERIFIER=false` | the draft passes unchecked |
| `no_sufficiency_check` | `USE_SUFFICIENCY_CHECK=false` | retrieved context is always accepted |
| `transcript_only` | `USE_FRAME_EVIDENCE=false` | no frame (VISUAL) evidence |
| `no_reranker` | `USE_RERANKER=false` | **cannot differ from full in this replay**: the fixture ports rank lexically and the reranker service is stubbed |
| `no_evidence_guardrail` | `USE_EVIDENCE_GUARDRAIL=false` | evidence is not screened before the prompt |

`no_section_summaries` is not run: `USE_SECTION_SUMMARIES` only switches section-level transcript search, serving has it off, and the summary text
is never read at answer time, so the row would equal `full` (Goal 2).

## Path

`scripts/ops/rag-coverage-worker.cjs` (the existing isolated replay) runs the real LangGraph workflow on the frozen fixtures with the
production model settings: routing, sufficiency, verifier and citations on `gemma4:e2b-it-qat` through this laptop's Ollama (the host production
reaches over its reverse tunnel), ANSWER on Cloudflare `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (JSON schema on). The worker takes an optional complete
flag set per request; without it a turn is unchanged. **Retrieval is the fixture replay** (lexical ranking over the frozen chunks and scenes, no vector
search, no reranker service), not live retrieval: 60 of the 160 cases point at a single live reel, the other 100 need seeded user state that only fixtures
provide. The exact model ids are recorded per run in `manifest.json` / `production-settings.json` (names and ids only; credentials are never written).

Each flag is checked after the turn: the workflow reports which nodes it skipped, and an item whose flag did not take effect is saved as `failed`.

## Run

```sh
# credentials: a copy of the production env (never committed) and the Langfuse keys; Langfuse API tunnel on 127.0.0.1:13000
node eval/gen_ablation/runner.cjs generate --env-file <env> --langfuse-env <env> [--deadline <ISO>] [--resume <dir>]
node eval/gen_ablation/score.cjs --gen <generation dir> [--resume <score dir>]
node eval/gen_ablation/langfuse.cjs latency --gen <generation dir> --out latency.json
python3 eval/gen_ablation/analyze.py <generation dir> <score dir> --latency latency.json
node eval/gen_ablation/langfuse.cjs link --gen <generation dir> --score <score dir> --apply
```

The runner refuses to start unless `node eval/freeze.cjs --check` passes and the git tree is clean (tracked files and untracked files outside `eval/results/`).
One request at a time; a timeout (default 420 s) kills and restarts the worker; timeouts and crashes are retried twice, a workflow error once; the item is then saved with
its status (`failed` / `timeout`), never dropped. Configs run in the order above, so a `--deadline` leaves the last ones unrun, and the summary says which.

## What is scored

- **Judged answers** are the five content answer types (SEMANTIC_FACTS, SCENE_DESCRIPTION, MULTIMODAL_FACTS, MULTI_SOURCE_FACTS, QUOTE: 68 of the 160), the same set Judge v2 uses. Claim faithfulness is judged against the cited ranges; there are **no frozen nuggets for held-out cases**, so nugget recall is not computed and
  the combined score is claim faithfulness. An abstention on one of these answerable questions scores 0 (so "refuses more" cannot look like "more faithful"); faithfulness among *answered* questions is reported separately. Pass is combined >= 0.7, borderline re-judging as in Judge v2.4.
- **Other answer types** (abstention, access denial, memory, chat, metadata, recommendations) have nothing for the claims judge to check; only the code-computed abstention fields exist for them.
- **Abstained** = the sufficiency step recommended `REFUSE_NO_CONTEXT`, or the workflow ended with `finalFailureSource = NO_CONTEXT`. The rule was fixed from the saved *development* responses before any held-out answer was read. `degraded` = a fallback answer after a verifier, citation or provider failure (not an abstention).
  Abstention precision = abstentions on gold-`ABSTENTION` questions / all abstentions (over all 160); recall is reported next to it. ACCESS_DENIAL and CLARIFICATION answers also end `NO_CONTEXT`, so precision is below 1 for every config; compare configs, not the absolute value.
- **Citations** are computed in code (gold overlap share, best-citation IoU; Goal 3 rules), reported separately for questions that name their own time range (a `m:ss`, "N seconds/minutes", "first minute", "timestamp"; trivial) and for those that do not.
- **Tests**: every config against `full` on the cases both answered; paired bootstrap (95%, resampling whole videos), sign-flip permutation test on scores, exact McNemar on pass/fail and on abstention, Holm over the six comparisons within each metric and population. Significant = Holm p < 0.05 and the interval excludes 0. VISUAL (bucket) questions are reported separately.
- **Latency**: p50 / p95 per workflow step and end to end, from the trace node timings and, when read back, from the Langfuse observations.

Held-out cases are never used to choose anything here; there is nothing to choose.
