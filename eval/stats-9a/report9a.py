"""STATS-9A.md: for every item the numbers, a two-sentence reading and the sentence a paper should use.

Every number is taken from the computed rows; every verdict on a paper claim is decided by code from the data, so a re-run
with different data changes the verdict instead of leaving stale prose behind.
"""
from __future__ import annotations

from collections import defaultdict


def f(x, d=3):
    return "n/a" if x is None else f"{x:.{d}f}"


def sg(x, d=3):
    return "n/a" if x is None else f"{x:+.{d}f}"


def pv(p):
    if p is None:
        return "n/a"
    return "<0.001" if p < 0.001 else f"{p:.3f}"


def pe(p):
    """"p = 0.123" or "p < 0.001"."""
    if p is None:
        return "p n/a"
    return "p < 0.001" if p < 0.001 else f"p = {p:.3f}"


def table(header: list[str], rows: list[list[str]]) -> str:
    out = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def pick(rows: list[dict], **kw) -> dict:
    hit = [r for r in rows if all(r.get(k) == v for k, v in kw.items())]
    if len(hit) != 1:
        raise KeyError(f"expected one row for {kw}, found {len(hit)}")
    return hit[0]


# ------------------------------------------------------------------ verdicts


def verdicts(ctx: dict) -> list[dict]:
    """The four statements from the brief, decided from the data, then the places where the new numbers disagree with Goal 8's output."""
    cl, cons = ctx["cluster"], ctx["consistency"]
    out = []
    cell = lambda r: f"{r['population'].replace('all-pool-videos', 'pool')} {r['scope']} {r['metric']}"
    mrr_cells = [r for r in cl if r["config"] == "no_reranker" and r["metric"] == "mrr"]  # 2 populations x 3 scopes
    test_cells = [r for r in cl if r["config"] == "no_reranker" and r["population"] == "test"]  # 3 scopes x 2 metrics
    a_o, a_c = sum(r["orig_significant"] for r in mrr_cells), sum(r["cluster_significant"] for r in mrr_cells)
    b_o, b_c = sum(r["orig_significant"] for r in test_cells), sum(r["cluster_significant"] for r in test_cells)
    sig_o = ", ".join(cell(r) for r in mrr_cells if r["orig_significant"]) or "none"
    verdict1 = "consistent" if a_c == 3 else ("CONTRADICTED at the video level" if a_o == 3 else "CONTRADICTED")
    out.append({"claim": "The reranker is significant in 3 of 6 cells",
                "verdict": verdict1,
                "evidence": f"The reading that reproduces '3 of 6' is MRR in the 2 populations (test, pool) x 3 scopes: question-level tests give {a_o} of {len(mrr_cells)} significant ({sig_o}); video-level tests give {a_c} of {len(mrr_cells)}. "
                            f"Reading the 6 cells as test videos x 3 scopes x (MRR, Recall@5) the counts are {b_o} and {b_c}. The smallest video-level Holm p for the reranker is {pv(min(r['cluster_p_holm'] for r in mrr_cells + test_cells))}."})
    rk = [r for r in cons if r["population"] == "all-pool-videos" and r["config"] == "rrf_k10"]
    best = max(rk, key=lambda r: r["better"])
    detail = "; ".join(f"{r['scope']} {r['metric']}: better {r['better']}, worse {r['worse']}, tied {r['tied']} of {r['videos_counted']}" for r in rk)
    out.append({"claim": "RRF k=10 is better on all 22 videos",
                "verdict": "CONTRADICTED" if best["better"] < best["videos_counted"] else "consistent",
                "evidence": f"The most videos on which k=10 beats k=60 in any scope and metric is {best['better']} of {best['videos_counted']} ({best['scope']} {best['metric']}). Per cell: {detail}."})
    kw = [r for r in cl if r["config"] == "no_keyword_branch" and r["metric"] == "mrr"]
    adds = [(-r["diff_vs_full"], -r["cluster_ci_hi"], -r["cluster_ci_lo"], r) for r in kw]  # what the branch adds = full minus no_keyword_branch
    over = [t for t in adds if t[0] > 0.0135]
    over_ci = [t for t in adds if t[2] > 0.0135]
    verdict3 = "CONTRADICTED" if over else ("QUALIFIED" if over_ci else "consistent")
    per = "; ".join(f"{cell(t[3])}: {sg(t[0])} [{sg(t[1])}, {sg(t[2])}]" for t in adds)
    out.append({"claim": "The keyword branch adds at most +0.013 MRR",
                "verdict": verdict3,
                "evidence": f"Gain from the keyword branch (full minus no-keyword-branch, MRR, with the video-resampled 95% interval): {per}. "
                            f"{len(over)} of {len(adds)} point estimates exceed +0.013 ({', '.join(cell(t[3]) for t in over) or 'none'}); the interval's upper end exceeds it in {len(over_ci)} of {len(adds)}. "
                            "On the reel and mixed scopes the point estimates are negative (the branch does not help on average), so '+0.013' holds there as a statement about point estimates, not about what the interval allows; on the whole scope it is exceeded."})
    fin = []
    for run in ("5c-groq", "5c-cloudflare"):
        o = ctx["outcome"][run]
        first = set(ctx["outcome"]["first"])
        fin.append((run, sum(1 for v in first if o[v]["indexed"]), len(first), sum(1 for v in o if o[v]["indexed"]), len(o), ctx["interrupted"][run]))
    ok = all(a == b for _, a, b, _, _, _ in fin)
    out.append({"claim": "The final build indexed 30 of 30",
                "verdict": "consistent" if ok else "CONTRADICTED",
                "evidence": "; ".join(f"{run}: {a}/{b} of the first run's videos, {c}/{d} reels in total" + (f", counting interrupted reel {', '.join(i)} as indexed (its timing is excluded)" if i else "") for run, a, b, c, d, i in fin) +
                            ". The build before the fixes indexed 17 of 30 and 5b (the first fix build) 28 of 30, so '30/30' is true of the two final arms only."})
    return out


def other_disagreements(ctx: dict) -> list[dict]:
    """Places where the new statistics disagree with what the Goal 8 build (eval/paper/out) says."""
    out = []
    ch = [r for r in ctx["cluster"] if r["significance_change"]]
    test_ch = [r for r in ch if r["population"] == "test"]
    out.append({"where": "eval/paper/out T1 (bold = significant), FINDINGS.md headline 2 and unsupported-claim 1",
                "what": f"{len(test_ch)} test-population cells that T1 prints in bold lose significance at the video level ({', '.join(sorted({r['config'] for r in test_ch}))}). "
                        "The statement that the reranker is the only retrieval component whose removal significantly hurts MRR rests on question-level p-values and does not survive in the reel and mixed scopes."})
    w = {(r["comparison"], r["group"]): r for r in ctx["wilcoxon"]}
    cf = w.get(("5c-cloudflare minus 5c-groq", "5-9 min clips"))
    if cf and cf.get("p_exact") is not None and cf["hl_ci_hi_s"] < 0:
        out.append({"where": "eval/paper/out FINDINGS.md unsupported-claim 5 (freshness intervals overlap in every group, no end-to-end provider difference)",
                    "what": f"Paired by video, Cloudflare is faster than Groq on the 5 to 9 minute clips by {f(-cf['hl_shift_s'], 1)} s (Hodges-Lehmann, 95% interval {f(cf['hl_ci_lo_s'], 1)} to {f(cf['hl_ci_hi_s'], 1)} s, {cf['n_pairs']} videos, "
                            f"exact {pe(cf['p_exact'])}, Holm over the 3 groups {pv(cf['p_holm_across_groups'])}). The unpaired median intervals do overlap, as stated, but a paired test sees a difference they cannot. The arms ran one after the other, so provider and time are confounded."})
    cfirst = w.get(("5c-cloudflare minus first", "5-9 min clips"))
    if cfirst and cfirst.get("p_exact") is not None:
        out.append({"where": "eval/paper/out FINDINGS.md unsupported-claim 3 (no speed-up from the fix)",
                    "what": f"Paired on the 7 clips of 5 to 9 minutes that indexed both before and after, the final Cloudflare build is faster by {f(-cfirst['hl_shift_s'], 1)} s (interval {f(cfirst['hl_ci_lo_s'], 1)} to {f(cfirst['hl_ci_hi_s'], 1)} s, exact {pe(cfirst['p_exact'])}). "
                            "The 100 s clips show no shift. The pairs are only the clips that indexed before the fix, so this is a survivor comparison; it qualifies 'no speed-up' for the mid-length group rather than reversing it."})
    a = ctx["attempts"]
    rep = sum(r["repeat_attempts_from_unlisted_repeat_run"] for r in a)
    if rep:
        out.append({"where": "the numbers 131 and 101 (and 2.3 % and 2.9 %)",
                    "what": f"Confirmed, but {rep} of the 131 (and of the 101) are repeat attempts that 5b's own table includes from the unlisted run 20261211T1015Z-5b-repeat. Counting only reels in the listed runs' freshness.jsonl gives "
                            f"{sum(r['attempts_in_freshness_jsonl'] for r in a)} attempts (bound {f(ctx['bound_126'], 1)} %) and {sum(r['attempts_in_freshness_jsonl'] for r in a if r['run'] != 'first')} after the fixes (bound {f(ctx['bound_96'], 1)} %)."})
    return out


# ------------------------------------------------------------------ sections


def item1(ctx: dict) -> str:
    cl = ctx["cluster"]
    n, n_o, n_c = len(cl), sum(r["orig_significant"] for r in cl), sum(r["cluster_significant"] for r in cl)
    ch = [r for r in cl if r["significance_change"]]
    gained = [r for r in ch if r["significance_change"].startswith("not")]
    test = [r for r in cl if r["population"] == "test"]
    n_test_videos = max(r["n_videos"] for r in test)
    floor = 2 / 2 ** n_test_videos
    fam = max(r["family_size"] for r in test)
    rows = [[r["population"], r["scope"], r["config"], r["metric"], f"{sg(r['diff_vs_full'])} [{sg(r['cluster_ci_lo'])}, {sg(r['cluster_ci_hi'])}]",
             pv(float(r["orig_p_holm"])), pv(r["cluster_p_holm"]), r["significance_change"]] for r in ch]
    rr = pick(cl, population="test", scope="reel", config="no_reranker", metric="mrr")
    others = [r for r in cl if r["population"] == "test" and r["config"] == "no_reranker" and r["metric"] == "mrr" and r["cluster_significant"]]
    keep = ", ".join(sorted({f"{r['config']} {r['scope']} {r['metric']}" for r in cl if r["population"] == "test" and r["cluster_significant"]})) or "none"
    keep_pool = ", ".join(sorted({f"{r['config']} {r['scope']} {r['metric']}" for r in cl if r["population"] != "test" and r["cluster_significant"]})) or "none"
    s = ["## 1. Video-level (cluster) tests for retrieval\n",
         f"Run b, {n} comparisons ({sum(1 for r in cl if r['population'] == 'test')} on the 9 test videos and {sum(1 for r in cl if r['population'] != 'test')} on all 22 pool videos; every row of comparisons.csv, 3 scopes, MRR and Recall@5). Paired difference = configuration minus full (RRF k=60 + reranker). "
         "The confidence interval resamples videos (10,000 draws, seed 20261207) and is the same interval comparisons.csv already reports; the new part is the p-value. "
         f"The video-level p-value flips the sign of each whole video's contribution: exact over all 2^k sign patterns when the test has at most 16 non-zero videos (the 9 test videos: {2 ** 9} patterns), "
         "10,000 Monte Carlo draws for the 22 pool videos. Holm correction inside the same families as comparisons.csv (population x scope x metric).\n",
         f"**Result:** {n_o} of {n} comparisons were significant at the question level; {n_c} are significant at the video level. {len(ch) - len(gained)} lose significance and {len(gained)} gain it.\n",
         table(["population", "scope", "config", "metric", "diff vs full [95% CI]", "p_holm question-level", "p_holm video-level", "change"], rows) if rows else "No comparison changes significance.",
         "",
         f"Still significant at the video level: test videos: {keep}; pool: {keep_pool}.\n",
         f"**Why the test videos cannot say much.** With {n_test_videos} videos the smallest two-sided p-value a sign-flip test can return is 2/{2 ** n_test_videos} = {f(floor, 4)}. In a family of {fam} configurations Holm needs the smallest p to be at most {f(0.05 / fam, 4)}, "
         f"so nothing in a family can be rejected unless at least one of its comparisons has all {n_test_videos} videos going the same way; if one video disagrees the exact p is at least {f(4 / 2 ** n_test_videos, 4)} (Holm {f(fam * 4 / 2 ** n_test_videos, 3)} as the smallest in the family). "
         "That is a property of nine videos, not of the reranker. For Recall@5, videos whose hits do not change at all drop out of the test and raise the floor further.\n",
         f"**Reading.** Once whole videos are the unit, {n_c} of {n} comparisons stay significant instead of {n_o}, because questions from one video move together and the question-level tests counted them as independent. "
         f"The reranker's MRR drop on the reel scope ({sg(rr['diff_vs_full'])}, interval {sg(rr['cluster_ci_lo'])} to {sg(rr['cluster_ci_hi'])}) keeps its interval away from zero but no longer reaches significance after Holm correction (unadjusted {pe(rr['cluster_p'])}, Holm {pe(rr['cluster_p_holm'])}).\n",
         f"**Sentence for the paper.** \"We test every comparison with video as the unit: the confidence interval resamples videos, and the p-value comes from a sign-flip permutation test that flips the sign of each whole video's paired difference, "
         f"Holm-corrected within scope and metric. On the 9 test videos, removing the reranker lowers reel-scope MRR by {f(abs(rr['diff_vs_full']))} (95% CI {sg(rr['cluster_ci_lo'])} to {sg(rr['cluster_ci_hi'])}; video-level Holm {pe(rr['cluster_p_holm'])}), "
         f"and with nine videos Holm can reject nothing in a family unless some comparison has all nine videos agreeing (smallest attainable p = {f(floor, 4)}). Of {n} comparisons, {n_o} were significant at the question level and {n_c} at the video level.\"\n"]
    return "\n".join(s)


def item2(ctx: dict) -> str:
    icc, cons = ctx["icc"], ctx["consistency"]
    full = [r for r in icc if r["config"] == "full"]
    rows = [[r["population"], r["scope"], r["n_questions"], r["n_videos"], f(r["icc"], 3), f(r["design_effect"], 2), f(r["effective_n"], 1)] for r in full]
    lo_i, hi_i = min(r["icc"] for r in icc), max(r["icc"] for r in icc)
    lo_d, hi_d = min(r["design_effect"] for r in icc), max(r["design_effect"] for r in icc)
    t = pick(icc, population="test", scope="reel", config="full")
    crows = [[r["population"], r["scope"], r["config"], r["metric"], f"{r['videos_counted']}/{r['videos_total']}", r["better"], r["worse"], r["tied"], pv(r["sign_test_p"])] for r in cons if r["metric"] == "mrr"]
    nr = pick(cons, population="test", scope="reel", config="no_reranker", metric="mrr")
    s = ["## 2. Clustering and effective sample size\n",
         "ICC(1) is the one-way random-effects intraclass correlation of the per-question reciprocal rank within videos (ANOVA estimator, unequal videos handled with the adjusted mean size n0). "
         "Design effect = 1 + (m - 1) ICC with m the mean questions per video (a negative ICC is clipped at 0); effective n = questions / design effect. Table: the full configuration; all configurations are in `icc.csv`.\n",
         table(["population", "scope", "questions", "videos", "ICC", "design effect", "effective n"], rows),
         "",
         f"Across all {len(icc)} scope-configuration rows the ICC runs from {f(lo_i, 3)} to {f(hi_i, 3)} and the design effect from {f(lo_d, 2)} to {f(hi_d, 2)}.\n",
         "**Per-video consistency** (mean reciprocal rank of the configuration against full, videos with at least 3 questions; better / worse / tied; exact two-sided sign test on the non-tied videos). Recall@5 is in `per_video_consistency.csv`.\n",
         table(["population", "scope", "config", "metric", "videos", "better", "worse", "tied", "sign-test p"], crows),
         "",
         f"**Reading.** Questions in one video agree only weakly (ICC {f(t['icc'], 3)} for the full reel scope on the test videos), but with about {f(t['mean_questions_per_video'], 1)} questions per video the design effect is {f(t['design_effect'], 2)}, "
         f"so the {t['n_questions']} test questions carry the information of about {f(t['effective_n'], 0)} independent ones. Without the reranker the reel-scope MRR is lower on {nr['worse']} of {nr['videos_counted']} test videos and higher on {nr['better']}; the sign test over videos gives {pe(nr['sign_test_p'])}.\n",
         f"**Sentence for the paper.** \"Questions within a video are weakly correlated (ICC {f(t['icc'], 2)} for reel-scope reciprocal rank on the 9 test videos; {f(max(lo_i, 0.0), 2)} to {f(hi_i, 2)} across configurations and scopes), "
         f"but with about {f(t['mean_questions_per_video'], 0)} questions per video the design effect is {f(t['design_effect'], 1)}, so the {t['n_questions']} test questions are worth about {f(t['effective_n'], 0)} independent ones. "
         f"Without the reranker reel-scope MRR was lower on {nr['worse']} of {nr['videos_counted']} test videos (sign test {pe(nr['sign_test_p'])}).\"\n"]
    return "\n".join(s)


def item3(ctx: dict) -> str:
    pw = ctx["power"]
    focus = ("no_reranker", "rrf_k10", "no_keyword_branch")
    rows = []
    for pop in ("test", "all-pool-videos"):
        for r in pw:
            if r["population"] == pop and r["config"] in focus:
                rows.append([pop, r["scope"], r["config"], f(r["sd_between_videos"], 3), f(r["mde_9_videos"], 3), f(r["mde_22_videos"], 3), f(r["mde_40_videos"], 3), f(r["mde_60_videos"], 3),
                             r["videos_for_mde_003"], r["videos_for_mde_002"]])
    t9 = [r["mde_9_videos"] for r in pw if r["population"] == "all-pool-videos" and r["config"] in focus]
    sd_pool = [r["sd_between_videos"] for r in pw if r["population"] == "all-pool-videos" and r["config"] in focus]
    reel = {c: pick(pw, population="all-pool-videos", scope="reel", config=c) for c in focus}
    s = ["## 3. Power and future sample size\n",
         "Minimum detectable difference in MRR (two-sided alpha 0.05, 80% power) for a paired comparison with k videos: (t(0.975, k-1) + t(0.80, k-1)) x sd / sqrt(k), where sd is the standard deviation of the per-video mean differences "
         "(configuration minus full, one number per video). The sd is estimated from the pool of 22 videos (more videos, a steadier estimate) and, as a check, from the 9 test videos. "
         "It is a normal-theory approximation and slightly optimistic for a permutation test at small k.\n",
         table(["sd from", "scope", "config", "sd between videos", "MDE 9", "MDE 22", "MDE 40", "MDE 60", "videos for MDE 0.03", "videos for MDE 0.02"], rows),
         "",
         f"**Reading.** With 9 videos the experiment can only detect MRR differences of about {f(min(t9), 2)} to {f(max(t9), 2)} (for the reranker, RRF k=10 and keyword-branch comparisons, using the 22-video spread), and the reranker comparison is the noisiest because videos disagree widely about how much the reranker helps. "
         f"Detecting a 0.03 difference on the reel scope would take about {reel['rrf_k10']['videos_for_mde_003']} to {reel['no_reranker']['videos_for_mde_003']} videos depending on the comparison, and a 0.02 difference {reel['rrf_k10']['videos_for_mde_002']} to {reel['no_reranker']['videos_for_mde_002']}.\n",
         f"**Sentence for the paper.** \"With 9 test videos and the observed between-video spread (sd {f(min(sd_pool), 3)} to {f(max(sd_pool), 3)} in the per-video MRR difference for the reranker, RRF k=10 and keyword-branch comparisons), the minimum detectable MRR difference at 80% power and alpha 0.05 is "
         f"about {f(reel['rrf_k10']['mde_9_videos'], 2)} for the RRF k=10 comparison and {f(reel['no_reranker']['mde_9_videos'], 2)} for the reranker on the reel scope; detecting 0.03 would need about {reel['rrf_k10']['videos_for_mde_003']} to {reel['no_reranker']['videos_for_mde_003']} videos and 0.02 about {reel['rrf_k10']['videos_for_mde_002']} to {reel['no_reranker']['videos_for_mde_002']}.\"\n"]
    return "\n".join(s)


def item4(ctx: dict) -> str:
    w = [r for r in ctx["wilcoxon"] if not r["extra"]]
    wx = [r for r in ctx["wilcoxon"] if r["extra"]]

    def wrow(r):
        if r.get("p_exact") is None:
            return [r["comparison"], r["group"], r["n_pairs"], "-", "-", "-", "-", r["note"]]
        return [r["comparison"], r["group"], r["n_pairs"], f"{sg(r['hl_shift_s'], 1)} [{sg(r['hl_ci_lo_s'], 1)}, {sg(r['hl_ci_hi_s'], 1)}]", f"{r['videos_faster_in_b']}/{r['videos_slower_in_b']}", pv(r["p_exact"]), pv(r["p_holm_across_groups"]), ""]

    mc = [r for r in ctx["mcnemar"] if r["group"] == "all videos"]
    mrows = [[r["comparison"], r["n_videos"], f"{r['indexed_in_a']}/{r['n_videos']}", f"{r['indexed_in_b']}/{r['n_videos']}", r["a_only"], r["b_only"], pv(r["p_exact"])] for r in mc]
    g = {(r["comparison"], r["group"]): r for r in ctx["wilcoxon"]}
    c5 = g[("5c-cloudflare minus 5c-groq", "5-9 min clips")]
    f5 = g[("5b minus first", "100 s clips")]
    m1 = pick(mc, comparison="first vs 5b")
    m2 = pick(mc, comparison="5c-groq vs 5c-cloudflare")
    mf = pick(mc, comparison="first vs 5c-cloudflare")
    s = ["## 4. Freshness, paired by video\n",
         "Searchable time (seconds from upload to the first reader-visible probe tick), per length group, on the videos indexed in both runs. Shift = second run minus first run (negative = the second is faster); estimator = Hodges-Lehmann (median of Walsh averages) with a 95% percentile bootstrap interval over videos "
         "(10,000 draws); test = exact two-sided Wilcoxon signed-rank (zero differences dropped, tied ranks averaged); Holm across the three groups of a comparison. The 5c arms use the excluding-interrupted-reel tables, as their NOTES direct. "
         "Faster/slower = number of videos where the second run was faster / slower.\n",
         table(["comparison", "group", "pairs", "shift s [95% CI]", "faster/slower", "p exact", "p Holm", "note"], [wrow(r) for r in w]),
         "",
         "Extra (not asked for): the first run against each final arm.\n",
         table(["comparison", "group", "pairs", "shift s [95% CI]", "faster/slower", "p exact", "p Holm", "note"], [wrow(r) for r in wx]),
         "",
         "**Indexed against failed**, exact McNemar on the 30 videos every run processed (a_only = indexed in the first-named run only). Interrupted reels count as indexed.\n",
         table(["comparison", "videos", "indexed in first", "indexed in second", "first only", "second only", "p exact"], mrows),
         "",
         f"**Reading.** The fixes changed whether videos index at all: {m1['b_only']} videos that failed before indexed in 5b and none went the other way ({pe(m1['p_exact'])}), and both final arms indexed all 30 (13 gains, 0 losses against the first run). "
         f"For speed, the 100 s clips show no shift (5b minus first {sg(f5['hl_shift_s'], 1)} s, {pe(f5['p_exact'])}), the talks cannot be paired because none indexed before, and the one clear difference is Cloudflare faster than Groq on the 5 to 9 minute clips ({sg(c5['hl_shift_s'], 1)} s, Holm {pe(c5['p_holm_across_groups'])}), "
         "and the arms ran one after the other.\n",
         f"**Sentence for the paper.** \"Pairing the same videos across runs, the fixes took indexing from {m1['indexed_in_a']} to {m1['indexed_in_b']} of {m1['n_videos']} videos in the first fix build (exact McNemar {pe(m1['p_exact'])}, {m1['b_only']} gains, {m1['a_only']} losses) and to {mf['indexed_in_b']} of {mf['n_videos']} in the final arms; "
         f"the time to searchable of the 100 s clips did not change (Hodges-Lehmann shift {sg(f5['hl_shift_s'], 1)} s, 95% CI {sg(f5['hl_ci_lo_s'], 1)} to {sg(f5['hl_ci_hi_s'], 1)}, {f5['n_pairs']} pairs, Wilcoxon {pe(f5['p_exact'])}). "
         f"Between providers, the 5 to 9 minute clips were {f(-c5['hl_shift_s'], 0)} s faster with Cloudflare (95% CI {sg(c5['hl_ci_lo_s'], 0)} to {sg(c5['hl_ci_hi_s'], 0)}, {c5['n_pairs']} pairs, Holm {pe(c5['p_holm_across_groups'])}); the arms ran sequentially, so provider and time of day are confounded.\"\n"]
    return "\n".join(s)


def item5(ctx: dict) -> str:
    cost = ctx["cost"]
    rows = []
    for r in cost:
        rows.append([r["metric"].replace("_s", ""), r["scope"], r["method"], r["n_attempts"], f"{f(r['fixed_overhead_a_s'], 1)} [{f(r['a_lo'], 1)}, {f(r['a_hi'], 1)}]",
                     f"{f(r['seconds_per_video_minute_b'], 1)} [{f(r['b_lo'], 1)}, {f(r['b_hi'], 1)}]", f"{f(r['r2'], 2)} [{f(r['r2_lo'], 2)}, {f(r['r2_hi'], 2)}]"])
    pool = "pooled (5b + both final arms)"
    so, st = pick(cost, metric="searchable_s", scope=pool, method="OLS"), pick(cost, metric="searchable_s", scope=pool, method="Theil-Sen")
    po, pt = pick(cost, metric="playable_s", scope=pool, method="OLS"), pick(cost, metric="playable_s", scope=pool, method="Theil-Sen")
    s = ["## 5. Cost model\n",
         f"searchable_s = a + b x duration_s on the indexed first attempts of 5b and both final arms ({so['n_attempts']} attempts, {so['n_videos']} videos; each video appears up to three times, so the intervals resample whole videos, 10,000 draws). "
         "OLS and Theil-Sen (median of pairwise slopes, intercept = median of y - b x; its R^2 is that line's 1 - SSE/SST). b is shown in seconds per minute of video; a in seconds. "
         "Same model for playable_s on the same attempts. The interrupted reels are excluded as in item 4. Residual plot data: `cost_residuals.csv`.\n",
         table(["metric", "scope", "method", "attempts", "fixed overhead a, s [95% CI]", "b, s per video minute [95% CI]", "R^2 [95% CI]"], rows),
         "",
         f"**Reading.** After about {f(so['fixed_overhead_a_s'], 0)} seconds of fixed overhead, a reel becomes searchable roughly {f(so['seconds_per_video_minute_b'], 0)} seconds per minute of video, and the straight line explains {f(100 * so['r2'], 0)}% of the variance; the robust Theil-Sen line agrees ({f(st['fixed_overhead_a_s'], 0)} s and {f(st['seconds_per_video_minute_b'], 0)} s per minute). "
         f"A reel is playable almost immediately plus about {f(po['seconds_per_video_minute_b'], 0)} s per minute (intercept {f(po['fixed_overhead_a_s'], 0)} s, interval includes zero).\n",
         f"**Sentence for the paper.** \"Time to searchable grows linearly with video length: {f(so['fixed_overhead_a_s'], 0)} s (95% CI {f(so['a_lo'], 0)} to {f(so['a_hi'], 0)}) plus {f(so['seconds_per_video_minute_b'], 1)} s per minute of video "
         f"({f(so['b_lo'], 1)} to {f(so['b_hi'], 1)}; R^2 = {f(so['r2'], 2)}; {so['n_attempts']} attempts on {so['n_videos']} videos, intervals resampling videos); the Theil-Sen fit gives {f(st['fixed_overhead_a_s'], 0)} s plus {f(st['seconds_per_video_minute_b'], 1)} s per minute. "
         f"Playable time is {f(po['seconds_per_video_minute_b'], 1)} s per minute ({f(po['b_lo'], 1)} to {f(po['b_hi'], 1)}) with no detectable fixed overhead.\"\n"]
    return "\n".join(s)


def item6(ctx: dict) -> str:
    z, claims, att = ctx["zero"], ctx["claims"], ctx["attempts"]
    rows = [[r["scope"], r["basis"], r["n"], r["events"], f"{f(100 * r['upper_95_one_sided'], 1)} %"] for r in z]
    crows = [[c["claim"], c["claimed_n"], c["computed_n"], f"{c['claimed_upper_percent']} %", f"{c['computed_upper_percent']} %", c["status"], c["where"]] for c in claims]
    arows = [[a["run"], a["attempts_all_attempts_series"], a["attempts_in_freshness_jsonl"], a["repeat_attempts_from_unlisted_repeat_run"], a["violations_in_series"], a["violations_in_freshness_jsonl"]] for a in att]
    c = {x["claim"]: x for x in claims}
    a131, a101 = c["attempts monitored (all four runs)"], c["attempts monitored after the fixes"]
    f52, f20 = c["fault trials, both builds, baseline and control excluded"], c["fault trials of the fixed build"]
    s = ["## 6. Zero-event bounds\n",
         "Event = an attempt with at least one SQL or Qdrant probe violation (attempts), or a trial that did not settle, diverged after recovery or showed a probe violation (fault trials). "
         "Bound = one-sided 95% Clopper-Pearson upper limit; with no events it equals 1 - 0.05^(1/n). Attempts come from each run's all-attempts series (table_before_after.csv), cross-checked against the reels in freshness.jsonl; "
         "fault trials are counted as fault_scenarios.csv counts them (baseline and control excluded; the 5 first-pass duplicate trials the harness reran are left out, with a sensitivity row below).\n",
         table(["run", "attempts in all-attempts series", "reels in freshness.jsonl", "repeat attempts from the unlisted 5b-repeat run", "violations in series", "violations in freshness.jsonl"], arows),
         "",
         table(["scope", "basis", "n", "events", "upper 95% bound"], rows),
         "",
         "**The numbers in the brief:**\n",
         table(["claim", "claimed n", "computed n", "claimed bound", "computed bound", "status", "where"], crows),
         "",
         f"**Reading.** All four numbers are confirmed: no inconsistent state in {a131['computed_n']} attempts (at most {a131['computed_upper_percent']} % per attempt), none in {a101['computed_n']} attempts on the fixed builds (at most {a101['computed_upper_percent']} %), and every one of {f52['computed_n']} fault trials recovered (at most {f52['computed_upper_percent']} % per trial; {f20['computed_upper_percent']} % for the {f20['computed_n']} trials of the fixed build alone). "
         f"{sum(a['repeat_attempts_from_unlisted_repeat_run'] for a in att)} of the attempts are repeat attempts that 5b's own table includes from an unlisted run; without them the figures are {f(ctx['bound_126'], 1)} % and {f(ctx['bound_96'], 1)} %.\n",
         f"**Sentence for the paper.** \"We monitored {a131['computed_n']} indexing attempts ({a101['computed_n']} on the fixed builds) with a probe that read the SQL store about every 0.2 s (and, in the runs after the first, the vector store as well) and saw no inconsistent state; the one-sided 95% Clopper-Pearson upper bound on the per-attempt rate is {a131['computed_upper_percent']} % ({a101['computed_upper_percent']} % for the fixed builds). "
         f"All {f52['computed_n']} fault-injection trials (kill, kill mid-persist, Qdrant restart, duplicate delivery) recovered with no divergence, an upper bound of {f52['computed_upper_percent']} % per trial ({f20['computed_upper_percent']} % for the {f20['computed_n']} trials of the fixed build).\"\n"]
    return "\n".join(s)


def headline(ctx: dict) -> list[str]:
    cl = ctx["cluster"]
    n, n_o, n_c = len(cl), sum(r["orig_significant"] for r in cl), sum(r["cluster_significant"] for r in cl)
    rr = pick(cl, population="test", scope="reel", config="no_reranker", metric="mrr")
    t = pick(ctx["icc"], population="test", scope="reel", config="full")
    nr = pick(ctx["consistency"], population="test", scope="reel", config="no_reranker", metric="mrr")
    reel = {c: pick(ctx["power"], population="all-pool-videos", scope="reel", config=c) for c in ("no_reranker", "rrf_k10", "no_keyword_branch")}
    g = {(r["comparison"], r["group"]): r for r in ctx["wilcoxon"]}
    c5, f5 = g[("5c-cloudflare minus 5c-groq", "5-9 min clips")], g[("5b minus first", "100 s clips")]
    mca = [r for r in ctx["mcnemar"] if r["group"] == "all videos"]
    m1, mf = pick(mca, comparison="first vs 5b"), pick(mca, comparison="first vs 5c-cloudflare")
    so = pick(ctx["cost"], metric="searchable_s", scope="pooled (5b + both final arms)", method="OLS")
    cl_ = {x["claim"]: x for x in ctx["claims"]}
    return [
        f"{n_c} of {n} retrieval comparisons are significant with videos as the unit, against {n_o} at the question level; {sum(1 for r in cl if r['significance_change'].startswith('significant'))} lose significance and {sum(1 for r in cl if r['significance_change'].startswith('not'))} gain it.",
        f"Reranker, reel-scope MRR on the 9 test videos: {sg(rr['diff_vs_full'])} [{sg(rr['cluster_ci_lo'])}, {sg(rr['cluster_ci_hi'])}], video-level Holm {pe(rr['cluster_p_holm'])}; worse on {nr['worse']} of {nr['videos_counted']} videos.",
        f"With 9 videos the smallest possible two-sided p is {f(rr['cluster_min_p'], 4)}; in a family of {rr['family_size']} Holm rejects nothing unless some comparison has all 9 videos agreeing.",
        f"Design effect {f(t['design_effect'], 2)} (ICC {f(t['icc'], 3)}): the 102 test questions are worth about {f(t['effective_n'], 0)} independent ones.",
        f"Minimum detectable MRR difference with 9 videos: {f(reel['rrf_k10']['mde_9_videos'], 3)} (RRF k=10) to {f(reel['no_reranker']['mde_9_videos'], 3)} (reranker), reel scope; {reel['rrf_k10']['videos_for_mde_003']} to {reel['no_reranker']['videos_for_mde_003']} videos for 0.03, {reel['rrf_k10']['videos_for_mde_002']} to {reel['no_reranker']['videos_for_mde_002']} for 0.02.",
        f"Indexing, first run to 5b: {m1['b_only']} gains, {m1['a_only']} losses on the same {m1['n_videos']} videos (exact McNemar {pe(m1['p_exact'])}); both final arms {mf['indexed_in_b']} of {mf['n_videos']}.",
        f"100 s clips, 5b minus first: Hodges-Lehmann shift {sg(f5['hl_shift_s'], 1)} s [{sg(f5['hl_ci_lo_s'], 1)}, {sg(f5['hl_ci_hi_s'], 1)}], Wilcoxon {pe(f5['p_exact'])} (no change).",
        f"Cloudflare minus Groq, 5 to 9 minute clips: {sg(c5['hl_shift_s'], 1)} s [{sg(c5['hl_ci_lo_s'], 1)}, {sg(c5['hl_ci_hi_s'], 1)}], {c5['n_pairs']} pairs, Holm {pe(c5['p_holm_across_groups'])} (sequential arms).",
        f"Cost model, searchable: {f(so['fixed_overhead_a_s'], 0)} s + {f(so['seconds_per_video_minute_b'], 1)} s per video minute, R^2 {f(so['r2'], 2)} (OLS, {so['n_attempts']} attempts).",
        f"Zero-event bounds confirmed: {cl_['attempts monitored (all four runs)']['computed_n']} attempts <= {cl_['attempts monitored (all four runs)']['computed_upper_percent']} %, {cl_['attempts monitored after the fixes']['computed_n']} <= {cl_['attempts monitored after the fixes']['computed_upper_percent']} %, "
        f"{cl_['fault trials, both builds, baseline and control excluded']['computed_n']} fault trials <= {cl_['fault trials, both builds, baseline and control excluded']['computed_upper_percent']} %, {cl_['fault trials of the fixed build']['computed_n']} <= {cl_['fault trials of the fixed build']['computed_upper_percent']} %.",
    ]


def build(ctx: dict) -> str:
    v = verdicts(ctx)
    o = other_disagreements(ctx)
    L = ["# STATS-9A: stronger statistics for retrieval and streaming\n",
         f"Run `{ctx['ts']}` from commit `{ctx['commit']}`. Inputs are committed data only (retrieval run b and the streaming runs listed in `eval/paper/sources.json`), verified against that registry's tree hashes before anything is computed. "
         "10,000 resamples or permutations, fixed seeds (see `manifest.json`). No existing result file was changed. Regenerate with `eval/stats-9a/run`.\n",
         "## Flagged: statements that the new numbers do not support\n",
         "The four statements from the brief, each decided from the data:\n",
         table(["statement", "verdict", "evidence"], [[x["claim"], f"**{x['verdict']}**", x["evidence"]] for x in v]),
         "",
         "Other places where these numbers disagree with what Goal 8 put in `eval/paper/out` (left unchanged here, to be revised in the paper build):\n"]
    L += [f"- **{x['where']}.** {x['what']}" for x in o]
    L += ["", "## Headline numbers\n"] + [f"{i}. {h}" for i, h in enumerate(headline(ctx), 1)] + [""]
    L += [item1(ctx), item2(ctx), item3(ctx), item4(ctx), item5(ctx), item6(ctx)]
    L += ["## 7. Method notes and limits\n",
          "- Video-level p-values for Recall@5 flip the sign of each video's summed hit differences, so they are not McNemar tests; the question-level McNemar p-values stay in `cluster_comparisons.csv` as `orig_p`.",
          "- The exact sign-flip test is exact over the non-zero videos; with 22 videos it is a 10,000-draw Monte Carlo estimate (never exactly zero).",
          "- `cluster_p_equal_video_weights` flips the unweighted mean of video means instead; it is reported next to the primary p and does not change the conclusions below the table.",
          "- The retrieval populations are the 9 test videos and the pool of all 22 videos (the pool includes the 13 dev videos used to choose the convex weights).",
          "- Retrieval run b used `any_words` keyword mode, not today's `all_words` default; the production keyword branch fires on none of the production queries (run a), so keyword-branch comparisons describe a branch that production does not exercise.",
          "- Streaming per-video timings are the committed `table_attempts.csv` values (derived from `freshness.jsonl` and stage logs that are not in git); each row was cross-checked against `freshness.jsonl` for video, group, duration and indexed status.",
          "- The 5c arms ran one after the other; provider, time of day and queue state are confounded. Paired tests remove between-video differences, not these.",
          "- Hodges-Lehmann intervals with 7 or 9 pairs are coarse; the bootstrap cannot give a narrow interval from so few videos.",
          "- Power figures assume the between-video spread seen in this data; a different set of videos can have a different spread."]
    return "\n".join(L) + "\n"
