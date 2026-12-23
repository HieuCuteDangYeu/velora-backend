"""T15-T16 Goal 13B (results v3): the frozen retrieval ablation on the held-out videos and freshness of the Goal 13A ingestion run. Old tables stay as they are."""
from __future__ import annotations

from paperlib import CI, NA, Lab, Num, Table, derived, use

CONFIGS = [("full", "full (RRF k=60, then reranker on the top 12)"), ("vector_only", "vector only"), ("keyword_only", "keyword only"), ("no_tag_branch", "no tag branch"),
           ("no_keyword_branch", "no keyword branch"), ("no_reranker", "no reranker"), ("no_section_summaries", "no section summaries"), ("rrf_k10", "RRF k=10"),
           ("rrf_k100", "RRF k=100"), ("convex_tuned", "convex fusion, weights 0.7 / 0.3 / 0")]
POPS = [("old9", "old 9 test videos"), ("new", "new videos"), ("pooled", "pooled set (pre-registered)")]
SCOPE_LABEL = {"reel": "one reel", "mixed:4": "gold reel plus four others", "whole": "whole library"}
IDENTICAL = {"no_tag_branch": "identical to full (the tag branch is empty)", "no_section_summaries": "identical to full by construction"}


def spot_note(reg, runs) -> str:
    s = runs["d2_spot"].csv("spot_check_retrieval.csv")
    out = []
    for scope, lab in (("strict (wrong)", "strict"), ("any (fixable + wrong)", "all")):
        r = s.one(scope=scope)
        k = use(reg, f"t15.spot.{lab}.errors", r.n("errors", 0))
        n = use(reg, f"t15.spot.{lab}.marked", r.n("marked", 0))
        lo = use(reg, f"t15.spot.{lab}.lo", r.n("wilson_lo", 3, True))
        hi = use(reg, f"t15.spot.{lab}.hi", r.n("wilson_hi", 3, True))
        out.append(f"{k}/{n} {lab} (Wilson 95\\% [{lo}, {hi}])")
    return "Owner's spot check of 60 retrieval rows of the new set (Goal 13A): wrong rows " + out[0] + "; any problem (fixable or wrong) " + out[1] + ". The gold ranges were kept as they are."


def _scope_rows(t, tab, scope):
    t.span(SCOPE_LABEL[scope])
    for c, label in CONFIGS:
        cells = [Lab(label + (" (" + IDENTICAL[c] + ")" if c in IDENTICAL else ""))]
        for p, _ in POPS:
            r = tab.one(population=p, scope=scope, config=c)
            cells += [r.ci("mrr", "mrr_lo", "mrr_hi", rate=False), r.ci("recall5", "recall5_lo", "recall5_hi")]
        t.add_row(f"{scope}.{c}", cells)


def t15a_reel(reg, runs) -> Table:
    run = runs["ret_v3"]
    tab = run.csv("table.csv")
    cols = ["Configuration"] + [f"{lab}: {m}" for _, lab in POPS for m in ("MRR", "Recall@5")]
    note = (r"The frozen T1 configurations of Goal 2b, unchanged, on the held-out videos: old 9 test videos = the nine test videos of run b (development split), new videos = the 60 videos of Goal 13A that have reviewed answered rows, "
            r"pooled = the 12 old held-out videos of rag-diverse-v1 together with the new ones, the set the pre-registration names. Reviewed rows with the verdict answered only. Interval: percentile bootstrap over videos (2,000 resamples, seed 20261218), rows weighted by questions. "
            + spot_note(reg, runs) + r" Source: retrieval-v3 \texttt{table.csv}.")
    t = Table("T15A", "Retrieval ablation on held-out videos, one-reel scope: MRR and Recall@5 for the old test videos, the new videos and the pooled set.", cols, "l" + "cc" * 3, reg, note, wide=True)
    _scope_rows(t, tab, "reel")
    return t


def t15b_other(reg, runs) -> Table:
    run = runs["ret_v3"]
    tab = run.csv("table.csv")
    cols = ["Configuration"] + [f"{lab}: {m}" for _, lab in POPS for m in ("MRR", "Recall@5")]
    note = (r"Same configurations, populations and intervals as the previous table. Mixed scope: the gold reel plus four reels drawn with a fixed seed per question. Whole library: all 375 reels of the live index on 2026-12-21 "
            r"(run b searched 315). " + spot_note(reg, runs) + r" Source: retrieval-v3 \texttt{table.csv}.")
    t = Table("T15B", "Retrieval ablation on held-out videos, mixed and whole-library scopes.", cols, "l" + "cc" * 3, reg, note, wide=True)
    for scope in ("mixed:4", "whole"):
        _scope_rows(t, tab, scope)
    return t


def t15c_paired(reg, runs) -> Table:
    run = runs["ret_v3"]
    comp = run.csv("comparisons.csv")
    cols = ["Scope", "Configuration against full", "MRR difference [95% CI]", "Holm p", "Recall@5 difference [95% CI]", "Holm p", "MDE (MRR)"]
    note = (r"Pooled set, paired by question: configuration minus full, with a video-level bootstrap interval (2,000 resamples, seed 20261218), a sign-flip test over videos (10,000 flips, exact when 16 or fewer videos differ) "
            r"and Holm correction within each scope and metric across the configurations. Bold = Holm p below 0.05 and the interval excludes 0. No tag branch and no section summaries rank exactly like full and are not tested. "
            r"MDE: minimum detectable paired MRR difference at 80\% power from the between-video SD of the differences (45 videos with 5 or more answered rows). Source: retrieval-v3 \texttt{comparisons.csv}.")
    t = Table("T15C", "Pooled set: each retrieval configuration against the full configuration.", cols, "llccccc", reg, note, wide=True)
    for scope in ("reel", "mixed:4", "whole"):
        t.span(SCOPE_LABEL[scope])
        for c, label in CONFIGS:
            if c == "full" or c in IDENTICAL:
                continue
            m = comp.one(population="pooled", scope=scope, config=c, metric="mrr")
            r5 = comp.one(population="pooled", scope=scope, config=c, metric="recall5")
            t.add_row(f"{scope}.{c}", [Lab(SCOPE_LABEL[scope]), Lab(label),
                                       m.ci("diff", "lo", "hi", rate=False, bold=m.raw("significant") == "True"), m.n("p_holm", 3),
                                       r5.ci("diff", "lo", "hi", rate=False, bold=r5.raw("significant") == "True"), r5.n("p_holm", 3), m.n("mde", 3)])
    return t


def t15d_headline(reg, runs) -> Table:
    run = runs["ret_v3"]
    tab = run.csv("table.csv")
    cols = ["Population", "Videos with 5+ rows", "Questions", "Recall@5, mean of per-video values [95% CI]", "Recall@5, per question [95% CI]"]
    note = (r"Target T2: Recall@5 at one-reel scope of 0.85 or more on the held-out videos; headline = mean of the per-video values over videos with 5 or more answered rows, the per-question value beside it. "
            r"A target counts as met and confirmed when the point estimate and the interval's lower bound both reach it. Interval: percentile bootstrap over videos (2,000 resamples, seed 20261218). Full configuration. "
            r"Source: retrieval-v3 \texttt{table.csv}.")
    t = Table("T15D", "Target T2 on the held-out videos: Recall@5 at one-reel scope.", cols, "lcccc", reg, note)
    for p, lab in (("old9", "old 9 test videos (run b, context)"), ("new", "new videos"), ("pooled", "pooled set (pre-registered)")):
        r = tab.one(population=p, scope="reel", config="full")
        t.add_row(p, [Lab(lab), r.n("n_videos_5plus", 0), r.n("n_questions", 0), r.ci("recall5_video_mean", "recall5_video_mean_lo", "recall5_video_mean_hi"), r.ci("recall5", "recall5_lo", "recall5_hi")])
    return t


def t15f_tiers(reg, runs) -> Table:
    run = runs["ret_v3"]
    tier = run.csv("by_reference_tier.csv")
    cols = ["Reference tier", "Videos", "Questions", "Recall@5 [95% CI]", "MRR [95% CI]"]
    note = (r"Pooled set, full configuration, one-reel scope, by how the reference transcript was made: manual (a person transcribed it), auto-caption (the platform's captions) or indexed (the system's own transcript, optimistic by construction). "
            r"Interval: percentile bootstrap over videos (2,000 resamples, seed 20261218). Source: retrieval-v3 \texttt{by\_reference\_tier.csv}.")
    t = Table("T15F", "Retrieval by reference tier on the pooled held-out set (one-reel scope).", cols, "lcccc", reg, note)
    for tr in ("manual", "auto-caption", "indexed", "all"):
        r = tier.one(config="full", scope="reel", tier=tr)
        t.add_row("tier." + tr, [Lab(tr), r.n("n_videos", 0), r.n("n_questions", 0), r.ci("recall5", "recall5_lo", "recall5_hi"), r.ci("mrr", "mrr_lo", "mrr_hi", rate=False)])
    return t


def t15e_sensitivity(reg, runs) -> Table:
    run = runs["ret_v3"]
    sens = run.csv("sensitivity_without_detail.csv")
    cols = ["Configuration", "Questions", "Videos", "Videos with 5+ rows", "MRR [95% CI]", "Recall@5 [95% CI]"]
    note = (r"Pre-specified sensitivity analysis (DEVIATIONS.md, before any Goal 13B run): the pooled set without the question type detail, where the owner's spot-check failures cluster. Only 7 videos keep 5 or more answered rows, "
            r"fewer than the 44 the design needs, so this is \textbf{descriptive only}: no test, no MDE claim. One-reel scope. " + spot_note(reg, runs) + r" Source: retrieval-v3 \texttt{sensitivity\_without\_detail.csv}.")
    t = Table("T15E", "Sensitivity analysis without the question type detail (descriptive only).", cols, "lccccc", reg, note, wide=True)
    for c, label in CONFIGS:
        r = sens.one(population="pooled_without_detail", scope="reel", config=c)
        t.add_row(c, [Lab(label), r.n("n_questions", 0), r.n("n_videos", 0), r.n("n_videos_5plus", 0), r.ci("mrr", "mrr_lo", "mrr_hi", rate=False), r.ci("recall5", "recall5_lo", "recall5_hi")])
    return t


def t16a_freshness(reg, runs) -> Table:
    run = runs["fresh_v3"]
    cls, suc, cm, bnd = run.csv("by_duration_class.csv"), run.csv("success_rates.csv"), run.csv("cost_model.csv"), run.csv("consistency_bounds.csv")
    cols = ["Scope", "Indexed (Wilson 95\\% CI)", "Reader-visible violations [one-sided 95\\% upper bound, \\%]", "Short reels: playable p50 (s)", "Short reels: searchable p90 (s)", "Seconds per video minute, searchable (OLS)"]
    note = (r"Playable = media-completion outbox event; searchable = every Postgres and Qdrant probe agrees. Short reels are 3 minutes or less. Old = the three after-fix arms of Goals 5b and 5c (33 videos, 92 attempts with timing); "
            r"new = the 60 videos of Goal 13A (30 short, 30 long), one attempt each. Intervals: percentile bootstrap over videos (10,000 resamples, seed 20261207, the RQ1 method). "
            r"Source: freshness-v3 \texttt{success\_rates.csv}, \texttt{consistency\_bounds.csv}, \texttt{by\_duration\_class.csv}, \texttt{cost\_model.csv}.")
    t = Table("T16A", "Freshness of the Goal 13A ingestion run (RQ1 method): old videos, new videos and pooled.", cols, "lccccc", reg, note, wide=True)
    items = [("old", "old (3 after-fix arms)", "old (3 after-fix arms, attempts)", "old after-fix arms (5b + 5c-groq + 5c-cloudflare), attempts monitored", "old, 33 videos (5b + 5c-groq + 5c-cloudflare, pooled after-fix series)"),
             ("new", "new (Goal 13A)", "new (Goal 13A, attempts)", "new run (Goal 13A), attempts monitored", "new, 60 videos (Goal 13A)"),
             ("pooled", "pooled old + new", "pooled old + new", "pooled old + new, attempts monitored", "pooled old + new")]
    for key, lab, s_scope, b_scope, c_scope in items:
        s, b = suc.one(scope=s_scope), bnd.one(scope=b_scope)
        short = cls.where(scope=c_scope, duration_class="short reel (3 min or less)")
        slope = cm.one(metric="searchable_s", scope=c_scope, method="OLS")
        if short:
            sh = short[0]
            ply, sch = sh.ci("playable_median_s", "playable_median_lo", "playable_median_hi", digits=1, ci_digits=1, rate=False), sh.ci("searchable_p90_s", "searchable_p90_lo", "searchable_p90_hi", digits=1, ci_digits=1, rate=False)
        else:
            ply = sch = NA("n/a", "by_duration_class.csv")
        t.add_row(key, [Lab(lab), s.ci("rate", "wilson_lo", "wilson_hi", digits=3), CI(b.n("violations", 0), b.n("violations", 0), b.n("upper_95_percent", 2), digits=0, ci_digits=2), ply, sch,
                        slope.ci("seconds_per_video_minute_b", "b_lo", "b_hi", digits=1, ci_digits=1, rate=False)])
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T17: T13 model rows on the held-out videos
def t17a_models(reg, runs) -> Table:
    from tables_f import RANK_LABEL, _ci
    run = runs["mod_v3"]
    arms = run.csv("arms.csv")
    cols = ["Ranking"] + [f"{lab}: {m}" for _, lab in (("old_heldout", "old held-out (11 videos)"), ("new", "new videos"), ("pooled", "pooled")) for m in ("MRR", "R@5")]
    first = arms.one(population="pooled", ranking="dense_bge_m3", scope="reel", metric="MRR")
    n = use(reg, "t17.n", first.n("n", 0), 0)
    v = use(reg, "t17.videos", first.n("videos", 0), 0)
    note = (rf"The T13 model rows on the held-out videos: {n} answered questions on {v} videos (rows of the old held-out videos of rag-diverse-v1 and of the Goal 13A set). The BGE-M3 ranking and the production reranker (mMARCO) are the "
            r"production pools and reranker scores of the retrieval-v3 collection; multilingual-e5-large and bge-reranker-v2-m3 ran on side indexes (CPU, float32) over the 7,591 chunks of the 375 reels in the live index on 2026-12-21. "
            r"Rerankers re-order the top 12 of the BGE-M3 dense list. Interval: percentile bootstrap over videos (2,000 resamples, seed 20261218) with questions weighted equally. Source: models-v3 \texttt{arms.csv}.")
    t = Table("T17A", "Embedding and reranker models on the held-out videos: MRR and Recall@5 by scope (T13 rows, v3).", cols, "l" + "cc" * 3, reg, note, wide=True)
    for scope in ("reel", "mixed4", "whole"):
        t.span({"reel": "one reel", "mixed4": "gold reel plus four others", "whole": "whole library"}[scope])
        for rk, label in RANK_LABEL:
            cells = [Lab(label)]
            for pop in ("old_heldout", "new", "pooled"):
                for m in ("MRR", "R@5"):
                    cells.append(_ci(arms.one(population=pop, ranking=rk, scope=scope, metric=m), "mean", "lo", "hi", rate=False))
            t.add_row(f"{scope}.{rk}", cells)
    return t


def t17b_model_tests(reg, runs) -> Table:
    from tables_f import _dci
    run = runs["mod_v3"]
    con = run.csv("contrasts.csv")
    cols = ["Population", "Scope", "Contrast", "Metric", "Difference [95% CI]", "Sign-flip p", "Holm p", "MDE"]
    note = (r"Paired differences over the same questions (first ranking minus second), bootstrap resampling whole videos; p from the video-level sign-flip test; Holm over the contrasts and metrics of one group (embedding or reranker) "
            r"within a population and scope. Bold: Holm $p<0.05$ and the interval excludes 0. MDE: smallest difference detectable at 80\% power from the spread of per-video differences. Source: models-v3 \texttt{contrasts.csv}.")
    t = Table("T17B", "Embedding and reranker models on the held-out videos: paired tests by video (T13 rows, v3).", cols, "lllllccc", reg, note, wide=True)
    for pop, plabel in (("pooled", "pooled"), ("new", "new videos"), ("old_heldout", "old held-out")):
        for scope in ("reel", "mixed4", "whole"):
            t.span(f"{plabel}, {scope}")
            for r in con.where(population=pop, scope=scope):
                t.add_row(f"{pop}.{scope}.{r.raw('contrast')}.{r.raw('metric')}", [Lab(plabel), Lab(scope), Lab(r.raw("contrast")), Lab(r.raw("metric")), _dci(r), r.n("p_flip", 4), r.n("p_holm", 4), r.n("mde", 3)])
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T18: generation ablation on the new answer cases
GEN_CFG = [("full", "full"), ("naive_rag", "naive RAG"), ("transcript_only", "transcript only (no frame evidence)"), ("no_sufficiency_check", "no sufficiency check"), ("no_verifier", "no verifier")]
GEN_POP = [("primary", "primary: old 68 + all 174 new content cases"), ("new_only", "new only: 174 content cases"), ("sens1", "sensitivity 1: 101 cases the owner did not flag"), ("sens2", "sensitivity 2: 156 cases without the 18 no-speech cases")]


def _sig(cmp_, pop, metric, cfg) -> bool:
    if cfg == "full":
        return False
    r = cmp_.where(population=pop, metric=metric, config=cfg)
    return bool(r) and r[0].raw("significant") == "True"


def t18a_generation(reg, runs) -> Table:
    run = runs["gen_v3"]
    tab, cmp_ = run.csv("table.csv"), run.csv("comparisons.csv")
    cols = ["Configuration", "Cases", "Combined [95% CI]", "Nugget recall [95% CI]", "Claim faithfulness, answered [95% CI]", "False abstention [95% CI]", "Pass at 0.7 [95% CI]"]
    note = (r"Fixture replay of the production answer workflow with Judge v2.4 (claude-haiku-4-5-20251001, temperature 0) and the frozen nuggets of the 174 new content cases. New cases: three replays, the value of a case is the mean over the replays; "
            r"old cases (primary set only): the single Goal 4b run. The 60 unanswerable new cases are in no content set (T18B). Interval: percentile bootstrap over videos (2,000 resamples, seed 20261218). "
            r"\textbf{Bold}: video-level sign-flip test against full, Holm over the four comparisons within the population and metric, $p<0.05$ and the interval of the difference excludes 0 (T18C). "
            r"A refusal on an answerable question counts 0 on combined. Source: generation-v3 \texttt{table.csv}, \texttt{comparisons.csv}.")
    t = Table("T18A", "Generation ablation on the Goal 13A answer cases: combined score, nugget recall, faithfulness, false abstention and pass rate.", cols, "lcccccc", reg, note, wide=True)
    for pop, plabel in GEN_POP:
        t.span(plabel)
        for cfg, label in GEN_CFG:
            r = tab.one(population=pop, config=cfg)
            t.add_row(f"{pop}.{cfg}", [Lab(label), r.n("cases", 0), r.ci("combined", "combined_lo", "combined_hi", bold=_sig(cmp_, pop, "combined", cfg), rate=False),
                                       r.ci("nugget_recall", "nugget_recall_lo", "nugget_recall_hi", bold=_sig(cmp_, pop, "nugget_recall", cfg), rate=False),
                                       r.ci("faithfulness_answered", "faithfulness_answered_lo", "faithfulness_answered_hi", bold=_sig(cmp_, pop, "faithfulness", cfg), rate=False),
                                       r.ci("false_abstention", "false_abstention_lo", "false_abstention_hi", bold=_sig(cmp_, pop, "false_abstention", cfg), rate=False),
                                       r.ci("pass_rate", "pass_rate_lo", "pass_rate_hi", bold=_sig(cmp_, pop, "pass", cfg), rate=False)])
    return t


def t18b_decline(reg, runs) -> Table:
    run = runs["gen_v3"]
    tab, cmp_ = run.csv("table.csv"), run.csv("comparisons.csv")
    cols = ["Configuration", "Unanswerable cases (videos)", "Declined, video-level bootstrap [95% CI]", "Declined, Wilson [95% CI]"]
    note = (r"Target T3 part three: unanswerable questions declined $\geq 95\%$. New set: the 60 ABSTENTION cases of Goal 13A (30 asking for audio the video does not contain, 30 asking about a time after the video ends), three replays averaged per case; "
            r"primary set: with the 24 ABSTENTION cases of Goal 4b. Declined = the answer abstains by the rule of \texttt{score.cjs} (sufficiency step recommends refusing, or no usable context). Wilson interval on the case counts, rounded from the replay mean; replays are not independent, so it is optimistic. "
            r"The pre-registered limit stands: with fewer than about 75 unanswerable questions a Wilson lower bound of 0.95 cannot be reached. \textbf{Bold}: differs from full, Holm over four comparisons. Source: generation-v3 \texttt{table.csv}.")
    t = Table("T18B", "Declining unanswerable questions (ABSTENTION cases) by configuration.", cols, "lccc", reg, note, wide=False)
    for pop, plabel in (("new_only", "new only (60 cases)"), ("primary", "primary (24 old + 60 new cases)")):
        t.span(plabel)
        for cfg, label in GEN_CFG:
            r = tab.one(population=pop, config=cfg)
            t.add_row(f"{pop}.{cfg}", [Lab(label), r.n("decline_cases", 0), r.ci("decline_rate", "decline_lo", "decline_hi", bold=_sig(cmp_, pop, "decline", cfg), rate=False), r.ci("decline_rate", "decline_wilson_lo", "decline_wilson_hi", rate=False)])
    return t


def t18c_differences(reg, runs) -> Table:
    run = runs["gen_v3"]
    cmp_ = run.csv("comparisons.csv")
    cols = ["Population", "Configuration minus full", "Metric", "Difference [95% CI]", "Holm p", "Videos worse / better / tied"]
    note = (r"Paired by case, configuration minus full, video-level percentile bootstrap (2,000 resamples, seed 20261218); p from the sign-flip test over whole videos (10,000 flips), Holm over the four comparisons within a population and metric. "
            r"Bold: Holm $p<0.05$ and the interval excludes 0. The last column counts videos in which the configuration scores lower, higher or equal. Source: generation-v3 \texttt{comparisons.csv}.")
    t = Table("T18C", "Generation ablation: paired differences from full, video-level tests (Holm).", cols, "lllccc", reg, note, wide=True)
    for pop, plabel in GEN_POP:
        t.span(plabel)
        for metric, mlabel in (("combined", "combined"), ("nugget_recall", "nugget recall"), ("faithfulness", "faithfulness"), ("false_abstention", "false abstention")):
            for cfg, label in GEN_CFG[1:]:
                r = cmp_.where(population=pop, metric=metric, config=cfg)
                if not r:
                    continue
                r = r[0]
                bold = r.raw("significant") == "True"
                t.add_row(f"{pop}.{metric}.{cfg}", [Lab(plabel.split(":")[0]), Lab(label), Lab(mlabel), CI(r.n("diff_vs_full", 3), r.n("ci_lo", 3), r.n("ci_hi", 3), bold, 3, 3), r.n("p_holm", 4),
                                                    Lab(f"{r.raw('videos_config_worse')} / {r.raw('videos_config_better')} / {r.raw('videos_tied')}")])
    return t


def t18d_replays(reg, runs) -> Table:
    run = runs["gen_v3"]
    rep, ovn = run.csv("replays.csv"), run.csv("old_vs_new.csv")
    cols = ["Replay", "Configuration", "Combined [95% CI]", "Difference from full [95% CI]"]
    note = (r"The 174 new content cases, one replay at a time: the same frozen fixtures, the same models, the same judge; differences between replays are model and judge noise. Interval: percentile bootstrap over videos (2,000 resamples, seed 20261218); "
            r"\textbf{bold}: the difference interval excludes 0. Source: generation-v3 \texttt{replays.csv}.")
    t = Table("T18D", "Generation ablation, replay by replay (new content cases): the verifier question.", cols, "llcc", reg, note, wide=False)
    for rp in ("1", "2", "3"):
        t.span(f"replay {rp}")
        for cfg, label in GEN_CFG:
            r = rep.one(replay=rp, config=cfg)
            d = r.ci("diff_vs_full", "diff_lo", "diff_hi", rate=False, bold=r.raw("diff_excludes_zero") == "True") if cfg != "full" else NA("reference", "replays.csv")
            t.add_row(f"{rp}.{cfg}", [Lab(f"replay {rp}"), Lab(label), r.ci("combined", "combined_lo", "combined_hi", rate=False), d])
    return t


def t18e_old_new(reg, runs) -> Table:
    run = runs["gen_v3"]
    ovn = run.csv("old_vs_new.csv")
    cols = ["Configuration", "Metric", "New (video means)", "Old 68 (video means)", "New minus old", "Permutation p"]
    note = (r"Unpaired difference of per-video means, new content cases (three replays averaged) minus the 68 old content cases of Goal 4b, with a two-sample permutation test over video means (10,000 permutations, seed 20261218). "
            r"The two sets differ in video selection, languages, question types and reference tier, so this is a description of what changed, not a test of the system. Source: generation-v3 \texttt{old\_vs\_new.csv}.")
    t = Table("T18E", "Generation ablation: the new content cases against the old 68.", cols, "llccc c".replace(" ", ""), reg, note, wide=False)
    for cfg, label in GEN_CFG:
        for m in ("combined", "faithfulness", "nugget_recall"):
            r = ovn.one(config=cfg, metric=m)
            t.add_row(f"{cfg}.{m}", [Lab(label), Lab(m.replace("_", " ")), r.n("new_mean", 3), r.n("old_mean", 3), r.n("diff_new_minus_old", 3), r.n("p_permutation", 4)])
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T19: answer-model rows (T12) on the new answer cases
ANS_ARMS = [("llama33_70b (production, mean of 3 replays)", "Llama 3.3 70B (production, three replays)"), ("scout", "Llama 4 Scout 17B-16E (hosted)"), ("gemma_e2b", "Gemma 4 E2B (local, hosted routing off)")]


def t19a_answer_models(reg, runs) -> Table:
    run = runs["ans_v3"]
    tab = run.csv("answer_table.csv")
    cols = ["Answer model", "Combined [95% CI]", "Nugget recall [95% CI]", "Faithfulness, answered [95% CI]", "False abstention [95% CI]", "Declined (60 unanswerable)", "Latency p50 / p90 (s)"]
    note = (r"The answer-model rows of T12 on the 174 new content cases and 60 unanswerable cases of Goal 13A, configuration full only, one replay per alternative model (the reference is the mean of the three production replays of T18A). "
            r"Same fixture replay and Judge v2.4 as T18. Gemma 4 E2B: hosted answer routing switched off by a per-request override, so the answer is written on the laptop worker. Latency of the fixture replay is not the production latency. Interval: percentile bootstrap over videos. Source: models-v3-answers \texttt{answer\_table.csv}.")
    t = Table("T19A", "Answer models on the Goal 13A answer cases (configuration full).", cols, "lcccccc", reg, note, wide=True)
    for key, label in ANS_ARMS:
        r = tab.one(arm=key)
        lat = [r.n("latency_p50_ms", 0), r.n("latency_p90_ms", 0)] if r.raw("latency_p50_ms") not in ("", None) else None
        latcell = NA("n/a", "reference arm: three replays in T18") if lat is None else Lab(f"{lat[0].value / 1000:.1f} / {lat[1].value / 1000:.1f}")
        t.add_row(key, [Lab(label), r.ci("combined", "combined_lo", "combined_hi", rate=False), r.ci("nugget_recall", "nugget_recall_lo", "nugget_recall_hi", rate=False),
                        r.ci("faithfulness_answered", "faithfulness_answered_lo", "faithfulness_answered_hi", rate=False), r.ci("false_abstention", "false_abstention_lo", "false_abstention_hi", rate=False),
                        r.n("decline_rate", 3), latcell])
    return t


def t19b_answer_model_tests(reg, runs) -> Table:
    run = runs["ans_v3"]
    con = run.csv("answer_contrasts.csv")
    cols = ["Model", "Metric", "Cases (videos)", "Difference from Llama 3.3 70B [95% CI]", "Sign-flip p", "Holm p"]
    note = (r"Paired differences on the same cases (alternative model minus the production Llama 3.3 70B), bootstrap resampling whole videos; sign-flip p over videos; Holm over the two alternative models within a metric. "
            r"Bold: Holm $p<0.05$ and the interval excludes 0. Source: models-v3-answers \texttt{answer\_contrasts.csv}.")
    t = Table("T19B", "Answer models against the production model: paired tests by video.", cols, "llcccc", reg, note, wide=False)
    for r in con.rows_as_list():
        t.add_row(f"{r.raw('arm')}.{r.raw('metric')}", [Lab(dict(ANS_ARMS)[r.raw("arm")] if r.raw("arm") in dict(ANS_ARMS) else r.raw("arm")), Lab(r.raw("metric")),
                                                      Lab(f"{r.n('n_cases', 0).value:.0f} ({r.n('n_videos', 0).value:.0f})"),
                                                      CI(r.n("diff_vs_70b", 3), r.n("ci_lo", 3), r.n("ci_hi", 3), r.raw("significant") == "True", 3, 3), r.n("p", 4), r.n("p_holm", 4)])
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T20: user experience through the public chat endpoint (T4)
UX_GROUPS = [("c1 answerable", "answerable, concurrency 1 (100 asked)"), ("c1 unanswerable", "unanswerable, concurrency 1 (20 asked)"), ("c2 answerable (concurrency 2)", "answerable, concurrency 2 (30 asked)")]
UX_MEASURES = [("send acknowledged", "send acknowledged"), ("first streamed answer text", "first streamed answer text"), ("final answer", "final answer"), ("first citation", "first citation")]


def t20a_ux_latency(reg, runs) -> Table:
    run = runs["ux_v3"]
    lat = run.csv("latency.csv")
    cols = ["Questions", "Measure", "Completed", "Median [95% CI] (s)", "p90 [95% CI] (s)"]
    note = (r"A client of the public chat endpoint (the path of the phone app) asked one new conversation per question; times run from the \texttt{send\_message} emit. Intervals: percentile bootstrap over videos (2,000 resamples, seed 20261218). "
            r"The first streamed text arrives within 100 ms of the final message: the answer is held until the verifier and the citation step finish. The citation arrives inside the final message. "
            r"Three of 150 questions did not complete (one 120 s timeout, one connection error, one \texttt{AI\_UNAVAILABLE}); they are in the denominator of the completion rate and out of the latencies. Source: ux-v3 \texttt{latency.csv}.")
    t = Table("T20A", "User experience: latency of the public chat endpoint on the Goal 13A questions.", cols, "llccc", reg, note, wide=True)
    for g, glabel in UX_GROUPS:
        t.span(glabel)
        for m, mlabel in UX_MEASURES:
            rr = lat.where(group=g, measure=m)
            if not rr:
                continue
            r = rr[0]
            t.add_row(f"{g}.{m}", [Lab(glabel), Lab(mlabel), r.n("n", 0), r.ci("median_s", "median_lo", "median_hi", digits=1, ci_digits=1, rate=False), r.ci("p90_s", "p90_lo", "p90_hi", digits=1, ci_digits=1, rate=False)])
    return t


def t20b_ux_rates(reg, runs) -> Table:
    run = runs["ux_v3"]
    rates = run.csv("rates.csv")
    cols = ["Measure", "n", "Rate [Wilson 95\\% CI]"]
    note = (r"Rates over completed answers unless the row says otherwise. The gold overlap is counted on answerable questions with a gold moment (81 of 130; the others have no timed gold). "
            r"The pre-registered rule is the lenient overlap rule; ``IoU $>$ 0'' is the brief's rule and gives the same counts here. ``Unflagged'' drops every case whose gold timing the owner flagged. "
            r"Declines were classified from the answers kept outside the repository (\texttt{classification.jsonl}): the client's first refusal pattern missed the standard wording, so every answer was classified again with one rule (see the run manifest). Source: ux-v3 \texttt{rates.csv}.")
    t = Table("T20B", "User experience: completion, declines, citations and gold overlap.", cols, "lcc", reg, note, wide=True)
    for i, r in enumerate(rates.rows_as_list()):
        label = r.raw("measure")
        if not r.has("rate"):
            continue
        if r.has("wilson_lo"):
            cell = r.ci("rate", "wilson_lo", "wilson_hi", digits=3)
        else:
            cell = r.n("rate", 1)
        t.add_row(f"rate{i}", [Lab(label), r.n("n", 0), cell])
    return t


def t20c_ux_stages(reg, runs) -> Table:
    run = runs["ux_v3"]
    st = run.csv("stages.csv")
    cols = ["Stage", "Turns", "Median [95% CI] (s)", "p90 [95% CI] (s)"]
    note = (r"Stage durations from the Langfuse observations of the production AI service (exported into the run; \texttt{stages.json}); a stage that did not run for a turn (a declined question skips the draft, the verifier and the citation step) is not counted. "
            r"Guardrails are the observations of type GUARDRAIL (the citation-coverage gate; the input guardrail has no observation). Video-level bootstrap as in T20A. Source: ux-v3 \texttt{stages.csv}.")
    t = Table("T20C", "User experience: where the time goes, by stage (Langfuse).", cols, "lccc", reg, note, wide=True)
    for r in st.rows_as_list():
        if r.raw("n") in ("0", "", None):
            continue
        t.add_row(r.raw("stage"), [Lab(r.raw("stage")), r.n("n", 0), r.ci("median_s", "median_lo", "median_hi", digits=2, ci_digits=2, rate=False), r.ci("p90_s", "p90_lo", "p90_hi", digits=2, ci_digits=2, rate=False)])
    return t
