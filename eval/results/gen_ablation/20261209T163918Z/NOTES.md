# Generation ablation, 160 held-out cases: paper-ready results (goal 4b)

Status: final. Held-out nuggets frozen by the owner (content hash `a59b3fda2e6086373a8d5a093a59fed4`); nugget recall and the combined score (mean of claim faithfulness and nugget recall, borderline rule on that mean) are in `table.csv`. Judge run `20261209T211238Z`. The per-item files (answers, judge items, traces) are in the archive named in `manifest.json` (`archive.path`, `archive.sha256`), not in git. The nugget files are git-ignored; only their sha256 is committed (`eval/nuggets/heldout-68.sha256.json`).

## Scope
This is a fixture replay with retrieval held fixed: lexical retrieval on the frozen fixtures and a stubbed reranker. It isolates the generation steps (answer, sufficiency check, verifier, evidence guardrail, frame evidence). Retrieval components are covered by Goal 2b. `no_reranker` cannot differ from `full` in this setting, so it is out of the headline table and stays in `comparisons.csv`, marked uninformative in replay.

Not run: `no_section_summaries` (section summaries are never read at answer time: `USE_SECTION_SUMMARIES` only switches section-level transcript search and serving has it off, so it would equal `full`).

## What was reused and what was regenerated
- Reused: the six saved configs of run `20261209T081923Z` (full, no_verifier, no_sufficiency_check, transcript_only, no_reranker, no_evidence_guardrail), unchanged.
- Regenerated: `naive_rag` only (run `20261209T155155Z`, commit `cab27831`), 160 of 160 ok, none failed or timed out. The first-run naive items are kept under `superseded/` and in the archive.
- Judge v2.4, Claude juror only (claude-haiku-4-5-20251001, temperature 0). Frozen at tag `paper-freeze-20261209`.

## naive_rag: root cause of the 136/160 fallbacks
A harness bug in the NAIVE_RAG route, not a property of naive RAG. `createNaiveSetupNode` hard-coded `requiredEvidence: [TRANSCRIPT, VISUAL]` and `reelQuestionType: MULTIMODAL_CONTENT` for every question. The draft step rejects an answer whose claims do not cite every required evidence type, retries once, and falls back to the no-context answer. A question that needs only one type can never pass.

Three traces (failing node `rag.draftAnswerNode`, status ERROR, `DraftAnswerGenerationError`), re-run with the warnings captured:

| case | answer type | trace | draft rejection (first try, retry) |
|---|---|---|---|
| ...-0043 | QUOTE | 892aa8e3fd56519a5287ba4d13007779 | omit required evidence types: VISUAL; same on retry |
| ...-0104 | SCENE_DESCRIPTION | f81874b11a91958611a7f9e672967cf3 | omit required evidence types: TRANSCRIPT; same on retry |
| ...-0113 | SCENE_DESCRIPTION | 4cccc767ad8c944ecd0ecc58d767116f | omit TRANSCRIPT, VISUAL; retry: unknown evidence ID |

Fix (commit `cab27831`, only with `NAIVE_RAG=true`, default unchanged): the naive route carries no router-derived contract (`requiredEvidence: []`, `reelQuestionType: NONE`). The question goes to the draft as is. Result: 160 of 160 synthesized, 0 fallbacks (was 136).

## naive_rag: what is still low, and why (reported as measured)
After the fix naive_rag still scores far below `full` on claim faithfulness, mostly because its answers lack citations: 20 of its 68 judged content answers carry any citation (`full`: 68 of 68), and the claims judge scores a claim without a cited range as unsupported. Evidence from the Langfuse observations of the 48 naive content answers with no citation:
- 30: the `llm.citation_attribution` call (gemma4:e2b-it-qat, 12 s limit) timed out (`STRUCTURED_COMPLETION_TIMEOUT`, warning "Citation attribution provider failed").
- 18: the call returned but selected no supporting evidence.
In the production graph a failed or empty attribution is rescued by the verifier's claim mappings (`buildVerifierMappingFallback`); the naive path has no verifier, so there is nothing to fall back on. This is how the naive baseline is wired (citation step as in production, no verifier), so it is reported as it is. Nothing was tuned (no longer timeout, no different citation step), because that would change the baseline after seeing its numbers.

## Abstention, reported as separate behaviours
The single abstention-precision number (which mixed access denials and clarifications with errors) is dropped. Per config, in `table.csv`:
- content questions (the 68 judged cases): false-abstention rate (abstained although the answer is in the video);
- ABSTENTION cases (24): abstention recall;
- ACCESS_DENIAL (16) and CLARIFICATION (4): how the turn ended (refusal, synthesized answer, fallback), in `table_refusal_clarify.csv`. These are behaviour, not abstention errors.
Abstained means `recommendedAction == REFUSE_NO_CONTEXT` or `finalFailureSource == NO_CONTEXT` (fixed from the dev responses before any held-out answer was read).

## Results (68 judged content cases; each config vs `full`; significant = Holm p < 0.05 and a 95% CI (resampled by video) that excludes 0)

| config | combined (CI) | nugget recall (CI) | pass at 0.7 | claim faithfulness | verdict vs full |
|---|---|---|---|---|---|
| full | 0.843 (0.796-0.885) | 0.762 (0.713-0.809) | 0.852 | 0.952 | baseline |
| naive_rag | 0.302 (0.241-0.354) | 0.391 (0.320-0.458) | 0.147 | 0.199 | significantly worse on all four |
| transcript_only | 0.496 (0.408-0.598) | 0.469 (0.382-0.568) | 0.529 | 0.990 | combined, recall, pass significantly worse; faithfulness not different |
| no_sufficiency_check | 0.724 (0.675-0.777) | 0.644 (0.587-0.703) | 0.735 | 0.854 | combined (Holm 0.045) and recall (0.014) significantly lower; pass and faithfulness not |
| no_verifier | 0.778 (0.719-0.832) | 0.721 (0.650-0.790) | 0.676 | 0.848 | combined (Holm 0.045), pass (0.047) and faithfulness (0.008) significantly lower; recall not |
| no_evidence_guardrail | 0.842 (0.798-0.883) | 0.763 (0.717-0.809) | 0.852 | 0.949 | no difference |

The two Holm values of 0.045 and 0.047 are close to the threshold; read those two rows as "probably lower", not as settled. `comparisons.csv` has every difference, interval, p and Holm p; `table.csv` carries them per config.

VISUAL questions (the 20 SCENE_DESCRIPTION cases, `table_visual.csv`): full 0.804, no_verifier 0.842, no_sufficiency_check 0.895, no_evidence_guardrail 0.797, none different from full. transcript_only and naive_rag score 0.000 (significant): without frame evidence the bot abstains on every one (transcript_only), and naive_rag answers that the visual evidence is not provided, because the lexical fixture retrieval returns transcript chunks for these questions.

## Abstention, three separate numbers (`table.csv`, `table_refusal_clarify.csv`)
| config | false abstention on the 68 content cases | abstention recall on the 24 ABSTENTION cases |
|---|---|---|
| full | 2/68 | 24/24 |
| naive_rag | 0/68 | 0/24 |
| no_verifier | 1/68 | 24/24 |
| no_sufficiency_check | 0/68 | 0/24 |
| transcript_only | 32/68 | 24/24 |
| no_evidence_guardrail | 2/68 | 24/24 |

Only transcript_only differs significantly on false abstention (47% vs 3%). naive_rag and no_sufficiency_check have no sufficiency step, so they lose all 24 abstentions. ACCESS_DENIAL (16) and CLARIFICATION (4), as behaviour: full, no_verifier, transcript_only and no_evidence_guardrail refuse all 16 access denials; no_sufficiency_check refuses none (8 synthesized answers, 8 workflow fallbacks) and naive_rag refuses none (16 synthesized answers). Clarifications: full ends 4/4 in a refusal-route turn (3 of them with a synthesized clarifying answer); naive_rag 0/4; no_sufficiency_check 1/4. naive_rag's "evidence not provided" answers are synthesized, not abstentions by the rule above, so its abstention numbers understate those soft refusals.

## Other notes
- Latency (p50 / p95, end to end, ms): full 14,146 / 50,575; naive_rag 17,954 / 40,005; no_verifier 13,346 / 56,508; no_sufficiency_check 16,115 / 55,491; transcript_only 6,463 / 46,575; no_evidence_guardrail 16,890 / 54,864. Per-step numbers are in `table_latency.csv`. One naive_rag trace had no observations in Langfuse (ingestion lag), so its per-step Langfuse rows have 159 traces.
- Failed or timed-out items: none in any config (`failures.csv` is empty; `generation-summary.json`).
- Replay caveat found while debugging: the fixture content port has no `getReelDescription`, so chapter-title resolution logs "Chapter title resolution failed" for every config in this replay (same for all configs, not fixed here).
- Langfuse: experiments `<config>__<sha>` (`naive_rag__cab27831` is new; the six others keep `__8e6fa244`); scores are the nugget-based ones; the earlier naive_rag experiment `naive_rag__8e6fa244` is superseded and still in Langfuse.
- Combined for an abstention on an answerable question is 0 (recall 0). Pass is combined >= 0.7.
