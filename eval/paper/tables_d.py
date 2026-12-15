"""Tables added with Goals 9A and 9B: T1b (video-level retrieval differences), T3B and T3C (generation differences, human correction, repeated replays),
T5B and T5C (paired freshness tests), T6C (zero-event bounds), T8A and T8B (cost model, power)."""
from __future__ import annotations

import paperlib as P
from paperlib import CI, NA, Lab, Num, Table, derived, use
from tables_a import GEN_CONFIGS, RETR_CONFIGS

RETR_ORDER = ["vector_only", "keyword_only", "no_keyword_branch", "no_reranker", "rrf_k10", "rrf_k100", "convex_tuned"]
SCOPE_LABEL = {"reel": "one reel", "mixed:4": "four reels", "whole": "whole index"}
LABEL = dict(RETR_CONFIGS)
GLABEL = dict(GEN_CONFIGS)
GEN_ORDER = ["naive_rag", "transcript_only", "no_sufficiency_check", "no_verifier", "no_evidence_guardrail"]
REPEATED = ["no_sufficiency_check", "no_verifier"]


def _neg(n: Num, run: str, digits: int | None = None, rate: bool = False) -> Num:
    return derived(-n.value, f"negation of {n.src}", run, n.digits if digits is None else digits, rate)


def _neg_ci(row, v: str, lo: str, hi: str, run: str, digits: int = 3, ci_digits: int = 3, bold: bool = False) -> CI:
    """'full minus configuration' columns of the human-calibration files, shown as configuration minus full (the paper's sign)."""
    a, b, c = row.n(v, digits), row.n(lo, ci_digits), row.n(hi, ci_digits)
    return CI(_neg(a, run, digits), _neg(c, run, ci_digits), _neg(b, run, ci_digits), bold, digits, ci_digits)


# ---------------------------------------------------------------------------------------------------------------------------- T1b
def t1b_retrieval_video(reg: P.Registry, runs: dict, population: str, tid: str, caption: str) -> Table:
    run = runs["s9a"]
    cc = run.csv("cluster_comparisons.csv")
    first = cc.where(population=population, scope="reel", config="no_reranker", metric="mrr")[0]
    nq, nv = use(reg, f"{tid}.n_questions", first.n("n_questions", 0), 0), use(reg, f"{tid}.n_videos", first.n("n_videos", 0), 0)
    cols = ["Configuration", "MRR diff [95% CI]", "p, video", "p, question", "R@5 diff [95% CI]", "p, video", "p, question"]
    note = (rf"{nq} questions on {nv} videos per scope. Paired difference, configuration minus full (RRF k=60 + reranker), with the 95\% interval resampled by video (the interval of "
            r"\texttt{comparisons.csv}). \emph{p, video}: sign-flip permutation test that flips the sign of each whole video's paired difference (exact for at most 16 videos with a "
            r"non-zero difference, 10\,000 Monte Carlo draws otherwise), Holm-adjusted within population, scope and metric. \emph{p, question}: the Holm-adjusted p of the original "
            r"question-level test (McNemar for R@5, sign-flip for reciprocal rank), which treats questions as independent. \textbf{Bold}: significant at the video level (Holm $p<0.05$). "
            r"" + (r"The tuned convex fusion is not shown: its weights were chosen on 13 of these 22 videos, so it is compared on the 9 test videos only. " if population == "all-pool-videos" else "") + r"Source: stats-9a \texttt{cluster\_comparisons.csv}.")
    t = Table(tid, caption, cols, "lcccccc", reg, note, wide=True)
    for scope in ("reel", "mixed:4", "whole"):
        t.span(SCOPE_LABEL[scope])
        for cfg in RETR_ORDER:
            if not cc.where(population=population, scope=scope, config=cfg, metric="mrr"):
                if not (cfg == "convex_tuned" and population == "all-pool-videos"):
                    raise P.BuildError(f"cluster_comparisons.csv has no row for {population} {scope} {cfg}")
                continue  # the convex weights were tuned on 13 of the 22 videos, so that configuration is only compared on the 9 test videos
            m = cc.one(population=population, scope=scope, config=cfg, metric="mrr")
            r = cc.one(population=population, scope=scope, config=cfg, metric="recall5")
            cells = [Lab(LABEL[cfg])]
            for row in (m, r):
                sig = row.raw("cluster_significant") == "True"
                cells += [row.ci("diff_vs_full", "cluster_ci_lo", "cluster_ci_hi", 3, 3, False, sig), row.n("cluster_p_holm", 4), row.n("orig_p_holm", 4)]
            t.add_row(f"{scope}.{cfg}", cells)
    return t


def t1b_test(reg, runs):
    return t1b_retrieval_video(reg, runs, "test", "T1B_TEST", "Retrieval ablation on the test videos: paired differences from full with video-level p-values.")


def t1b_all(reg, runs):
    return t1b_retrieval_video(reg, runs, "all-pool-videos", "T1B_ALL", "Retrieval ablation on all 22 videos: paired differences from full with video-level p-values.")


# ---------------------------------------------------------------------------------------------------------------------------- T3B
def t3b_differences(reg: P.Registry, runs: dict) -> Table:
    b = runs["s9b"]
    cc, ppi, rd, rc = b.csv("cluster_comparisons.csv"), b.csv("ppi_video.csv"), b.csv("repeats_differences.csv"), b.csv("repeats_conclusions.csv")
    cols = ["Configuration", "Combined diff [95% CI, videos]", "Holm p, question", "Holm p, video", "Corrected diff (PPI) [95% CI, videos]",
            "Human-only diff [95% CI, videos]", "Three replays: pooled diff [two-level CI]", "Replays (of 3) lower, 4b rule"]
    note = (r"Differences are configuration minus full, combined score, 68 held-out content cases (25 videos). Combined diff and the Holm p-values come from "
            r"stats-9b \texttt{cluster\_comparisons.csv}: the interval resamples videos; \emph{Holm p, question} is the original question-level test, \emph{Holm p, video} the sign-flip test "
            r"over whole videos; \textbf{bold}: significant at the video level. Corrected diff: prediction-powered estimate (the judge's difference on all 68 cases plus the mean human-minus-judge "
            r"difference on the cases labelled by one labeller), with the interval from resampling the 25 videos of the population (labelled cases come with their video) instead of the normal approximation "
            r"of the earlier table; the evidence-guardrail configuration was not labelled. Human-only diff: paired difference on the labelled cases alone (20 cases, 18 videos). "
            r"Three replays: full, no sufficiency check and no verifier were replayed three times on the same frozen fixtures (run 1 is the Goal 4b run) and judged by Judge v2.4; the pooled difference "
            r"averages the three runs and its interval resamples videos, then runs inside each drawn video. The last column counts the runs in which the case-level test of Goal 4b "
            r"(Holm over six configurations) again finds the configuration lower than full. Sources: stats-9b \texttt{cluster\_comparisons.csv, ppi\_video.csv, repeats\_differences.csv, repeats\_conclusions.csv}.")
    t = Table("T3B", "Generation ablation: differences from full, video-level tests, human correction and repeated replays.", cols, "lccccccc", reg, note, wide=True)
    for cfg in GEN_ORDER:
        g = cc.one(population="68 judged content cases", metric="combined", config=cfg)
        sig = g.raw("cluster_significant") == "True"
        cells = [Lab(GLABEL[cfg]), g.ci("diff_vs_full", "cluster_ci_lo", "cluster_ci_hi", 3, 3, False, sig), g.n("orig_p_holm", 4), g.n("cluster_p_holm", 4)]
        pr = ppi.where(metric="combined", target=f"full minus {cfg}")
        if pr:
            p = pr[0]
            cells.append(_neg_ci(p, "ppi_estimate", "video_ppi_lo", "video_ppi_hi", b.rel))
            cells.append(_neg_ci(p, "human_only_diff", "human_only_lo", "human_only_hi", b.rel))
        else:
            cells += [NA("not labelled", f"{b.rel}/ppi_video.csv has no row for {cfg}")] * 2
        if cfg in REPEATED:
            d = rd.one(metric="combined", config=cfg)
            cells.append(CI(d.n("pooled_diff", 3), d.n("two_level_lo", 3), d.n("two_level_hi", 3), bool(d.raw("two_level_excludes_zero") == "True"), 3, 3))
            cells.append(rc.one(metric="combined", config=cfg).n("runs_agreeing_4b_rule", 0))
        else:
            cells += [NA("not replayed", f"{b.rel}/repeats_differences.csv has no row for {cfg}")] * 2
        t.add_row(cfg, cells)
    return t


def t3c_repeats(reg: P.Registry, runs: dict) -> Table:
    b = runs["s9b"]
    pc, po = b.csv("repeats_per_config.csv"), b.csv("repeats_other_metrics.csv")
    # completion of the two extra replays and their scoring (from the run-time summaries and manifests)
    done = []
    for key in ("s9b_g2", "s9b_g3"):
        r = runs[key]
        s = r.json("generation-summary.json")
        ok = sum(v["ok"] for v in s["byConfig"].values())
        planned = sum(v["planned"] for v in s["byConfig"].values())
        done.append((use(reg, f"T3C.{key}.ok", derived(ok, "sum of byConfig[*].ok in " + f"{r.rel}/generation-summary.json", r.rel, 0), 0),
                     use(reg, f"T3C.{key}.planned", derived(planned, "sum of byConfig[*].planned in " + f"{r.rel}/generation-summary.json", r.rel, 0), 0), s["status"]))
    scored = []
    for key in ("s9b_s2", "s9b_s3"):
        r = runs[key]
        m = r.json("manifest.json")
        scored.append((use(reg, f"T3C.{key}.done", r.jnum("manifest.json", "counts.done", m["counts"]["done"], 0), 0),
                       use(reg, f"T3C.{key}.expected", r.jnum("manifest.json", "counts.expected", m["counts"]["expected"], 0), 0), m["status"]))
    cols = ["Configuration", "Run 1 (4b)", "Run 2", "Run 3", "SD of run means", "Per-item SD, mean", "Per-item SD, RMS", "Mean of runs [two-level 95% CI]"]
    note = (rf"Combined score, 68 held-out content cases, mean per run. Run 1 is the Goal 4b replay; runs 2 and 3 replay the same frozen fixtures with the same production model settings, one request at a time, "
            rf"and are judged by Judge v2.4 as in 4b. Run 2: {done[0][0]} of {done[0][1]} requests answered ({done[0][2]}), {scored[0][0]} of {scored[0][1]} judgements ({scored[0][2]}). "
            rf"Run 3: {done[1][0]} of {done[1][1]} answered ({done[1][2]}), {scored[1][0]} of {scored[1][1]} judged ({scored[1][2]}). "
            r"SD of run means: standard deviation of the three run means (two degrees of freedom: a size, not a precise value). Per-item SD: standard deviation of an item's score across the three runs, "
            r"averaged over items (mean) and as root mean square. The interval resamples the 25 videos, then the runs inside each drawn video. "
            r"Sources: stats-9b \texttt{repeats\_per\_config.csv}, the run summaries and manifests of runs 2 and 3.")
    t = Table("T3C", "Repeated replays: run-to-run variation of the combined score.", cols, "lccccccc", reg, note, wide=True)
    for cfg in ("full", "no_sufficiency_check", "no_verifier"):
        r = pc.one(config=cfg, metric="combined")
        t.add_row(cfg, [Lab(GLABEL[cfg]), r.n("mean_run1", 3, True), r.n("mean_run2", 3, True), r.n("mean_run3", 3, True), r.n("run_sd_of_mean", 4),
                        r.n("mean_item_sd", 3), r.n("rms_item_sd", 3), r.ci("mean_of_runs", "two_level_lo", "two_level_hi", 3, 3, True)])
    return t


# ---------------------------------------------------------------------------------------------------------------------------- T5B, T5C
def t5b_paired_shifts(reg: P.Registry, runs: dict) -> Table:
    a = runs["s9a"]
    w = a.csv("freshness_wilcoxon.csv")
    cols = ["Comparison (second minus first)", "Videos", "Pairs", "Hodges-Lehmann shift, s [95% CI]", "Exact Wilcoxon p", "Holm p (3 groups)"]
    note = (r"Time to searchable in seconds, paired by video: the shift is the Hodges--Lehmann estimate of the median paired difference (second arm minus first), its interval a bootstrap over the paired videos "
            r"(10\,000 resamples); the p-value is the exact Wilcoxon signed-rank test. Only videos that indexed in both arms form a pair, so rows that compare with the first run are comparisons of the clips "
            r"that indexed before the fix (a survivor comparison); the 15--60 minute talks never indexed in the first run and have no pairs. The final-build arms ran one after the other, Groq first, "
            r"so provider and time are confounded. Source: stats-9a \texttt{freshness\_wilcoxon.csv}.")
    t = Table("T5B", "Paired freshness comparisons: time to searchable, shift between arms.", cols, "lccccc", reg, note, wide=True)
    for r in w.rows:
        row = w.one(comparison=r["comparison"], group=r["group"])
        key = f"{r['comparison'][:14]}.{r['group'][:6]}"
        if row.has("hl_shift_s"):
            hl = CI(row.n("hl_shift_s", 1), row.n("hl_ci_lo_s", 1), row.n("hl_ci_hi_s", 1), row.n("p_holm_across_groups", 3).value < 0.05, 1, 1)
            cells = [Lab(r["comparison"]), Lab(r["group"]), row.n("n_pairs", 0), hl, row.n("p_exact", 3), row.n("p_holm_across_groups", 3)]
        else:
            na = row.na("no video indexed in both", "n_pairs")
            cells = [Lab(r["comparison"]), Lab(r["group"]), row.n("n_pairs", 0), na, na, na]
        t.add_row(key, cells)
    return t


def t5c_mcnemar(reg: P.Registry, runs: dict) -> Table:
    a = runs["s9a"]
    m = a.csv("freshness_mcnemar.csv")
    cols = ["Comparison", "Videos", "Indexed, first arm", "Indexed, second arm", "Only in first", "Only in second", "Exact McNemar p"]
    note = (r"Whether each video indexed at all, paired by video: exact McNemar test on the discordant videos (indexed in only one of the two arms). A reel interrupted by a harness fault "
            r"(Groq \texttt{099b9161}, Cloudflare \texttt{3be4da1b}; the reel itself was indexed, only its timing is unreliable) is counted as indexed. Source: stats-9a \texttt{freshness\_mcnemar.csv}.")
    t = Table("T5C", "Paired indexing success between arms (exact McNemar).", cols, "llccccc", reg, note, wide=True)
    for r in m.rows:
        row = m.one(comparison=r["comparison"], group=r["group"])
        t.add_row(f"{r['comparison'][:20]}.{r['group'][:6]}", [Lab(r["comparison"]), Lab(r["group"]), row.n("indexed_in_a", 0), row.n("indexed_in_b", 0),
                                                              row.n("a_only", 0), row.n("b_only", 0), row.n("p_exact", 4)])
    return t


# ---------------------------------------------------------------------------------------------------------------------------- T6C
def t6c_zero_events(reg: P.Registry, runs: dict) -> Table:
    a = runs["s9a"]
    zb, am = a.csv("zero_event_bounds.csv"), a.csv("attempts_monitored.csv")

    def pick(scope_prefix: str, basis_prefix: str):
        hit = [r for r in zb.rows if r["scope"].startswith(scope_prefix) and r["basis"].startswith(basis_prefix)]
        if len(hit) != 1:
            raise P.BuildError(f"zero_event_bounds.csv: expected one row for {scope_prefix!r} / {basis_prefix!r}, found {len(hit)}")
        return zb.one(scope=hit[0]["scope"], basis=hit[0]["basis"])

    all4, all4_f = pick("attempts monitored: all four runs", "all-attempts"), pick("attempts monitored: all four runs", "reels in the listed")
    fix, fix_f = pick("attempts monitored: after the fixes", "all-attempts"), pick("attempts monitored: after the fixes", "reels in the listed")
    rep = sum(int(r["repeat_attempts_from_unlisted_repeat_run"]) for r in am.rows)
    rep_n = derived(rep, f"sum of repeat_attempts_from_unlisted_repeat_run in {a.rel}/attempts_monitored.csv", a.rel, 0)
    cols = ["Scope", "Basis", "Trials", "Events", "Upper bound, one-sided 95%"]
    note = (r"Clopper--Pearson one-sided 95\% upper bound on the per-trial rate of an event when none was seen (with zero events: $1-0.05^{1/n}$). Attempts monitored: freshness attempts with consistency probes "
            r"(violations counted over the SQL and Qdrant probes); fault trials: kill, mid-persist kill, Qdrant restart and duplicate delivery; index failures: reels of the 30 videos of the first run that "
            r"did not index in a final-build arm. Rows that pool runs add the trials. "
            f"The pooled counts of the freshness tables ({use(reg, 'T6C.n_all4', all4.n('n', 0), 0)} attempts over all four runs, {use(reg, 'T6C.n_fix', fix.n('n', 0), 0)} after the fixes) include "
            f"{use(reg, 'T6C.repeat_attempts', rep_n, 0)} repeat attempts of the 5b run that come from a repeat run which is not registered; counting only the reels of the registered runs' "
            rf"\texttt{{freshness.jsonl}} gives {use(reg, 'T6C.n_all4f', all4_f.n('n', 0), 0)} and {use(reg, 'T6C.n_fixf', fix_f.n('n', 0), 0)} attempts "
            r"(bounds in the last rows of each pair). Source: stats-9a \texttt{zero\_event\_bounds.csv}, \texttt{attempts\_monitored.csv}.")
    t = Table("T6C", "Zero-event upper bounds: how large a failure rate the monitored trials can rule out.", cols, "llccc", reg, note, wide=True)
    for r in zb.rows:
        row = zb.one(scope=r["scope"], basis=r["basis"])
        t.add_row(f"{r['scope'][:30]}.{r['basis'][:12]}", [Lab(r["scope"]), Lab(r["basis"]), row.n("n", 0), row.n("events", 0), row.n("upper_95_one_sided", 3, True)])
    return t


# ---------------------------------------------------------------------------------------------------------------------------- T8
def t8a_cost(reg: P.Registry, runs: dict) -> Table:
    a = runs["s9a"]
    cm = a.csv("cost_model.csv")
    cols = ["Time", "Fit on", "Method", "Attempts", "Fixed overhead $a$ (s) [95\\% CI]", "Seconds per video minute $b$ [95\\% CI]", "$R^2$ [95\\% CI]"]
    note = (r"Model: time from upload $= a + b \times$ video length in minutes, one row per attempt of the final-build runs. \emph{Searchable}: first probe tick at which readers see the reel; \emph{playable}: media-completion event. "
            r"Pooled: 5b and both 5c arms (92 attempts of 33 videos). OLS and Theil--Sen fits; intervals bootstrap over videos (10\,000 resamples). The fit on all lengths is dominated by the long talks, "
            r"so $b$ describes the whole range and says little about a single 100 s clip. Source: stats-9a \texttt{cost\_model.csv}.")
    t = Table("T8A", "Cost model for time to playable and searchable: fixed overhead and seconds per video minute.", cols, "lllcccc", reg, note, wide=True)
    for r in cm.rows:
        row = cm.one(metric=r["metric"], scope=r["scope"], method=r["method"])
        t.add_row(f"{r['metric'][:5]}.{r['scope'][:6]}.{r['method'][:3]}",
                  [Lab("searchable" if r["metric"] == "searchable_s" else "playable"), Lab(r["scope"]), Lab(r["method"]), row.n("n_attempts", 0),
                   CI(row.n("fixed_overhead_a_s", 1), row.n("a_lo", 1), row.n("a_hi", 1), False, 1, 1),
                   CI(row.n("seconds_per_video_minute_b", 1), row.n("b_lo", 1), row.n("b_hi", 1), False, 1, 1), CI(row.n("r2", 2), row.n("r2_lo", 2), row.n("r2_hi", 2), False, 2, 2)])
    return t


def t8b_power(reg: P.Registry, runs: dict) -> Table:
    a = runs["s9a"]
    pw = a.csv("power.csv")
    cols = ["Videos in sd", "Scope", "Configuration", "SD between videos", "MDE, 9 videos", "MDE, 22", "MDE, 40", "MDE, 60", "Videos for MDE 0.03", "Videos for MDE 0.02"]
    note = (r"Minimum detectable difference in MRR (two-sided $\alpha=0.05$, 80\% power) for a paired comparison over $k$ videos: $(t_{0.975,k-1}+t_{0.80,k-1})\,sd/\sqrt{k}$, with $sd$ the standard deviation of the "
            r"per-video mean differences (configuration minus full) estimated on the 9 test videos or on all 22 videos. Normal-theory approximation, slightly optimistic for a permutation test at small $k$. "
            r"Source: stats-9a \texttt{power.csv}.")
    t = Table("T8B", "Power: smallest MRR difference detectable with 9, 22, 40 and 60 videos, and videos needed for 0.03 and 0.02.", cols, "llcccccccc", reg, note, wide=True)
    for pop, plabel in (("test", "9 test videos"), ("all-pool-videos", "22 videos")):
        for scope in ("reel", "mixed:4", "whole"):
            for cfg in ("no_keyword_branch", "no_reranker", "rrf_k10"):
                r = pw.one(population=pop, scope=scope, config=cfg)
                t.add_row(f"{pop[:4]}.{scope}.{cfg}", [Lab(plabel), Lab(SCOPE_LABEL[scope]), Lab(LABEL[cfg]), r.n("sd_between_videos", 3), r.n("mde_9_videos", 3), r.n("mde_22_videos", 3),
                                                       r.n("mde_40_videos", 3), r.n("mde_60_videos", 3), r.n("videos_for_mde_003", 0), r.n("videos_for_mde_002", 0)])
    return t
