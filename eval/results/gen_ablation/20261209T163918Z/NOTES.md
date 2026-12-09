# Generation ablation, 160 held-out cases: paper-ready results (goal 4b)

Status: DRAFT. Tables, the nugget-based combined score and the archive are added after the owner has reviewed and frozen the held-out nuggets.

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
