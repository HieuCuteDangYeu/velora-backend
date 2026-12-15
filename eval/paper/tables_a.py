"""T1 retrieval, T2 temporal grounding, T3 generation ablation."""
from __future__ import annotations

import sys

import paperlib as P
from paperlib import CI, NA, Lab, Num, Run, Table, derived, esc, use

sys.path.insert(0, str(P.REPO / "eval" / "stats"))
from velora_stats import wilson_interval  # noqa: E402

SCOPES = [("reel", "one reel"), ("mixed:4", "four reels"), ("whole", "whole index")]
RETR_CONFIGS = [
    ("full", "full (RRF k=60 + reranker)"), ("vector_only", "vector only"), ("keyword_only", "keyword only"),
    ("no_keyword_branch", "no keyword branch"), ("no_tag_branch", "no tag branch$^\\dagger$"), ("no_reranker", "no reranker"),
    ("no_section_summaries", "no section summaries$^\\dagger$"), ("rrf_k10", "RRF k=10"), ("rrf_k100", "RRF k=100"),
    ("convex_tuned", "convex fusion, tuned"),
]
GEN_CONFIGS = [
    ("full", "full"), ("naive_rag", "naive RAG"), ("transcript_only", "transcript only"), ("no_sufficiency_check", "no sufficiency check"),
    ("no_verifier", "no verifier"), ("no_evidence_guardrail", "no evidence guardrail"),
]


def t1_retrieval(reg: P.Registry, runs: dict) -> Table:
    b, a = runs["retrieval_b"], runs["retrieval_a"]
    tab, cmp_ = b.csv("table.csv"), runs["s9a"].csv("cluster_comparisons.csv")
    b.csv("comparisons.csv")  # the question-level tests; their video-level counterparts (9A) decide the bold below
    cols = ["Configuration"] + [f"{s[1]} {m}" for s in SCOPES for m in ("MRR", "R@5")]
    # the keyword-branch fact for the note comes from run a
    kw = a.json("analysis.json")["branch_coverage"]["keyword"]
    k_hit = a.jnum("analysis.json", "branch_coverage.keyword.records_with_candidates", kw["records_with_candidates"], 0)
    k_rec = a.jnum("analysis.json", "branch_coverage.keyword.records", kw["records"], 0)
    qrows = a.json("manifest.json")["flags"]["querySource"]["rowsWithProductionQuery"]
    q_n = a.jnum("manifest.json", "flags.querySource.rowsWithProductionQuery", qrows, 0)
    searches = derived(q_n.value * len(SCOPES), f"{q_n.src} x {len(SCOPES)} scopes", a.rel, 0)
    mode_b = b.json("manifest.json")["flags"]["keywordQueryMode"]
    mode_a = a.json("manifest.json")["flags"]["keywordQueryMode"]
    first = tab.one(config="full", scope="reel", population="test")
    n_q = first.n("n_questions", 0); n_v = first.n("n_videos", 0)
    note = (f"Test videos only ({use(reg, 'T1.n_videos', n_v)} videos, {use(reg, 'T1.n_questions', n_q)} questions per scope); "
            r"value [95\% CI, resampled by video]. \textbf{Bold}: significantly different from full with videos as the unit (video-level sign-flip test, Holm-adjusted $p<0.05$; the question-level p-values and the video-level ones for every comparison are in T1b). "
            r"$^\dagger$ ranks every pool exactly like full, so there is nothing to test. "
            rf"Run b ({esc(b.rel)}) sends the whole question and runs the keyword branch in \texttt{{{esc(mode_b)}}} mode, which is not today's default (\texttt{{{esc(mode_a)}}}). "
            rf"In run a ({esc(a.rel)}), which sends the production planner queries under \texttt{{{esc(mode_a)}}}, the keyword branch returned "
            f"{use(reg, 'T1.kw_hits', k_hit)} hits in {use(reg, 'T1.kw_records', k_rec)} records; none of the {use(reg, 'T1.prod_searches', searches)} "
            f"production-query searches ({use(reg, 'T1.prod_queries', q_n)} queries x {len(SCOPES)} scopes) fired it.")
    t = Table("T1", "Retrieval ablation on the test videos (run b). MRR and Recall@5 per scope.", cols, "l" + "c" * 6, reg, note, wide=True)
    for cfg, label in RETR_CONFIGS:
        cells = [Lab(label) if "$" not in label else Lab(label.replace("$^\\dagger$", " (†)"))]
        for scope, _ in SCOPES:
            row = tab.one(config=cfg, scope=scope, population="test")
            for metric, col, tname in (("mrr", "mrr", "permutation_rr"), ("recall5", "recall5", "mcnemar_recall5")):
                sig = False
                if cfg != "full":
                    c = cmp_.where(population="test", scope=scope, config=cfg, metric=metric)
                    sig = bool(c) and c[0].raw("cluster_significant") == "True"
                cells.append(row.ci(col, f"{col}_lo", f"{col}_hi", bold=sig))
        t.add_row(cfg, cells)
    return t


def t2_temporal(reg: P.Registry, runs: dict) -> Table:
    b, g = runs["retrieval_b"], runs["gen"]
    tab, tmp = b.csv("table.csv"), b.csv("temporal.csv")
    cols = ["Scope", "Overlap hit@30", "Mean IoU", "R@1, IoU$\\geq$0.3", "R@1, IoU$\\geq$0.5", "R@1, IoU$\\geq$0.7"]
    note = (r"Part A: full configuration on the test videos (run b); value [95\% CI, resampled by video]. Overlap hit@30: a chunk overlapping the gold interval "
            r"appears in the top 30. R@1 at IoU: the top result's time range reaches that overlap with the gold interval. "
            r"Part B: time ranges cited by the generated answers (held-out cases), computed in code; the 60 questions that name their own range are all $\approx$1 and are not shown. "
            r"Definitions: \texttt{eval/gen\_ablation/README.md}.")
    t = Table("T2", "Temporal grounding: where the retrieved or cited range lies against the gold range.", cols, "lccccc", reg, note, wide=True)
    t.span("A. Retrieval, full configuration (test videos)")
    for scope, label in SCOPES:
        row = tab.one(config="full", scope=scope, population="test")
        tr = tmp.one(config="full", scope=scope, population="test", length_bucket="all")
        cells = [Lab(label), row.ci("hit30", "hit30_lo", "hit30_hi"), tr.ci("mean_iou", "mean_iou_lo", "mean_iou_hi")]
        for th in ("0.3", "0.5", "0.7"):
            cells.append(tr.ci(f"r1_iou_{th}", f"r1_iou_{th}_lo", f"r1_iou_{th}_hi") if tr.has(f"r1_iou_{th}") else tr.na("not computed", f"r1_iou_{th}"))
        t.add_row("A." + scope, cells)
    t.rule()
    t.span("B. Answer citations on the 8 held-out questions that do not name their range: columns read gold overlap share, best-citation IoU")
    cit = g.csv("table_citations.csv")
    for cfg, label in GEN_CONFIGS:
        r = cit.one(config=cfg, questions="question does not name the range")
        t.add_row("B." + cfg, [Lab(label), r.n("gold_overlap_share", 3, True), r.n("best_iou", 3, True), NA("--", f"{g.rel}/table_citations.csv has no interval for {cfg}"),
                               NA("--", f"{g.rel}/table_citations.csv has no interval for {cfg}"), NA("--", f"{g.rel}/table_citations.csv has no interval for {cfg}")])
    return t


def t3_generation(reg: P.Registry, runs: dict) -> Table:
    g, h = runs["gen"], runs["human"]
    tab, cmp_, ppi = g.csv("table.csv"), runs["s9b"].csv("cluster_comparisons.csv"), h.csv("ppi.csv")
    g.csv("comparisons.csv")  # the question-level tests; the video-level ones (9B) decide the bold below
    cols = ["Configuration", "Combined", "PPI-corrected combined", "Nugget recall", "Claim faithfulness", "False abstention (68)",
            "Abstention recall (24)", "Pass@0.7 (judge threshold, see T4)"]
    note = (r"68 judged held-out content cases (25 videos); 24 ABSTENTION cases for abstention recall. Value [95\% CI, resampled by video]; \textbf{bold}: "
            r"significantly different from full with videos as the unit (video-level sign-flip test, Holm-adjusted $p<0.05$, stats-9b \texttt{cluster\_comparisons.csv}; the question-level p-values are in T3B). Combined is the mean of claim faithfulness and nugget recall (primary). "
            r"PPI-corrected combined: the judge's mean over all 68 cases plus the mean human-minus-judge difference on the cases labelled by one labeller (the author; "
            r"20 cases per configuration, 19 for naive RAG), with the prediction-powered interval clipped to [0,1]; the evidence-guardrail configuration was not labelled. "
            r"Claim faithfulness is over answered cases only (see source for n). False abstention and abstention recall: Wilson intervals computed in the build. "
            r"Pass@0.7 is a threshold on the judge's score, not a human judgement; the human-corrected pass differences are in T4.")
    t = Table("T3", "Generation ablation on the held-out cases (fixture replay, Judge v2.4).", cols, "lccccccc", reg, note, wide=True)
    for cfg, label in GEN_CONFIGS:
        r = tab.one(config=cfg)

        def sig(pop, metric):
            if cfg == "full":
                return False
            c = cmp_.where(population=pop, metric=metric, config=cfg)
            return bool(c) and c[0].raw("cluster_significant") == "True"

        def wil(kcol, ncol):
            k, n = r.n(kcol, 0), r.n(ncol, 0)
            w = wilson_interval(int(k.value), int(n.value))
            how = f"wilson_interval({k.src}, {n.src})"
            return CI(derived(w["p"], how, g.rel, 3, True), derived(w["lo"], how + " lo", g.rel, 2, True), derived(w["hi"], how + " hi", g.rel, 2, True),
                      sig_wil[(kcol)] if cfg != "full" else False)

        sig_wil = {"false_abstentions": sig("content questions: false abstention (abstained although the answer is in the video)", "abstained"),
                   "abstention_recall_hits": sig("ABSTENTION cases: abstention recall", "abstained")}
        if cfg in ("full", "naive_rag", "no_verifier", "no_sufficiency_check", "transcript_only"):
            p = ppi.one(human="A", metric="combined", target=cfg)
            ppi_cell = CI(p.n("ppi_estimate", 3, True), p.n("ppi_lo", 2, True), p.n("ppi_hi", 2, True))
        else:
            ppi_cell = NA("not labelled", f"{h.rel}/ppi.csv has no row for {cfg}")
        t.add_row(cfg, [Lab(label),
                        r.ci("combined_mean", "combined_lo", "combined_hi", bold=sig("68 judged content cases", "combined")),
                        ppi_cell,
                        r.ci("nugget_recall", "nugget_recall_lo", "nugget_recall_hi", bold=sig("68 judged content cases", "nugget_recall")),
                        r.ci("faithfulness_answered", "faithfulness_lo", "faithfulness_hi", bold=sig("68 judged content cases", "faithfulness")),
                        wil("false_abstentions", "content_cases"),
                        wil("abstention_recall_hits", "abstention_cases"),
                        r.ci("pass_rate", "pass_lo", "pass_hi", bold=sig("68 judged content cases", "pass"))])
    return t
