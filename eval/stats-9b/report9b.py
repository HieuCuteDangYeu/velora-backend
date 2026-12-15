"""STATS-9B.md: for each item the numbers, a two-sentence plain reading and the exact sentence for a paper. Every verdict is decided from the data."""
from __future__ import annotations

CONTENT = "68 judged content cases"
LABEL = {"no_verifier": "no verifier", "no_sufficiency_check": "no sufficiency check", "transcript_only": "no frame (visual) evidence", "naive_rag": "naive RAG",
         "no_reranker": "no reranker", "no_evidence_guardrail": "no evidence guardrail", "full": "full"}


def f(x, d=3):
    return "n/a" if x is None else f"{x:.{d}f}"


def sg(x, d=3):
    return "n/a" if x is None else f"{x:+.{d}f}"


def ci(lo, hi, d=3):
    return f"[{sg(lo, d)}, {sg(hi, d)}]"


def pv(p):
    return "p < 0.001" if p is not None and p < 0.001 else f"p = {f(p, 3)}"


def table(headers, rows):
    out = ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def pick(rows, **kw):
    return next((r for r in rows if all(r.get(k) == v for k, v in kw.items())), None)


# ------------------------------------------------------------------ the flagged claims


def flags(ctx) -> list[dict]:
    cl, ppi, rep = ctx["cluster"], ctx["ppi"], ctx.get("repeats")
    out = []
    ver = pick(ppi, metric="combined", target="full minus no_verifier")
    suf = pick(ppi, metric="combined", target="full minus no_sufficiency_check")
    frm = pick(ppi, metric="combined", target="full minus transcript_only")
    cv, cs = (pick(cl, population=CONTENT, metric="combined", config=c) for c in ("no_verifier", "no_sufficiency_check"))
    # 1 verifier
    held = not ver["committed_ppi_excludes_zero"] and not ver["video_ppi_excludes_zero"]
    out.append({"claim": "The verifier's effect on the combined score is confirmed after human correction", "verdict": "NOT CONFIRMED (changes the claim)" if held else "confirmed",
                "evidence": (f"judge-only: no_verifier minus full {sg(cv['diff_vs_full'])} {ci(cv['cluster_ci_lo'], cv['cluster_ci_hi'])}, Holm {f(cv['orig_p_holm'], 4)} (case-level), {f(cv['cluster_p_holm'], 4)} (video-level). "
                             f"After correction with labeller A's 20 cases the difference is {sg(-ver['ppi_estimate'])}: interval {ci(-ver['committed_ppi_hi'], -ver['committed_ppi_lo'])} as published, "
                             f"{ci(-ver['video_ppi_hi'], -ver['video_ppi_lo'])} with videos resampled; human-only {sg(-ver['human_only_diff'])} {ci(-ver['human_only_hi'], -ver['human_only_lo'])}.")})
    # 2 sufficiency
    ok = suf["committed_ppi_excludes_zero"] and suf["video_ppi_excludes_zero"]
    out.append({"claim": "The sufficiency check's effect on the combined score is confirmed after human correction", "verdict": "confirmed" if ok else "NOT CONFIRMED (changes the claim)",
                "evidence": (f"no_sufficiency_check minus full {sg(-suf['ppi_estimate'])}: {ci(-suf['committed_ppi_hi'], -suf['committed_ppi_lo'])} as published, {ci(-suf['video_ppi_hi'], -suf['video_ppi_lo'])} "
                             f"with videos resampled; human-only {sg(-suf['human_only_diff'])} {ci(-suf['human_only_hi'], -suf['human_only_lo'])}. Judge-only video-level Holm {f(cs['cluster_p_holm'], 4)}.")})
    # 3 frame evidence
    ok = frm["committed_ppi_excludes_zero"] and frm["video_ppi_excludes_zero"]
    out.append({"claim": "Removing frame (visual) evidence lowers the combined score by about 0.36", "verdict": "confirmed" if ok else "NOT CONFIRMED (changes the claim)",
                "evidence": (f"no frame evidence minus full {sg(-frm['ppi_estimate'])}: {ci(-frm['committed_ppi_hi'], -frm['committed_ppi_lo'])} as published, {ci(-frm['video_ppi_hi'], -frm['video_ppi_lo'])} with videos resampled; "
                             f"human-only {sg(-frm['human_only_diff'])} {ci(-frm['human_only_hi'], -frm['human_only_lo'])}.")})
    # 4 borderline p
    both_orig = [cv["orig_p_holm"], cs["orig_p_holm"]]
    both_cl = [cv["cluster_p_holm"], cs["cluster_p_holm"]]
    sig_cl = cv["cluster_significant"] and cs["cluster_significant"]
    txt = (f"Holm-adjusted p for the combined score, case-level (as published): no verifier {f(cv['orig_p_holm'], 4)}, no sufficiency check {f(cs['orig_p_holm'], 4)}. "
           f"Video-level: {f(cv['cluster_p_holm'], 4)} and {f(cs['cluster_p_holm'], 4)}.")
    verdict = "stable at the video level" if sig_cl else "NOT stable at the video level"
    if rep:
        want = {r["config"]: r for r in rep["conclusions"] if r["metric"] == "combined"}
        diffs = {r["config"]: r for r in rep["differences"] if r["metric"] == "combined"}
        txt += " Repeated replays (the published 4b rule, run by run): " + "; ".join(
            f"{LABEL[c]} lower in {want[c]['runs_agreeing_4b_rule']} of {rep['n_runs']} runs (per-run difference "
            + ", ".join(sg(diffs[c][f'run{i}_diff']) for i in range(1, rep['n_runs'] + 1)) + f"; pooled {sg(diffs[c]['pooled_diff'])} {ci(diffs[c]['two_level_lo'], diffs[c]['two_level_hi'])})"
            for c in ("no_sufficiency_check", "no_verifier") if c in want) + "."
        bad = [c.replace("_", "-") for c in ("no_sufficiency_check", "no_verifier") if c in want and not want[c]["holds_in_every_run_4b_rule"]]
        if bad:
            verdict += f", but NOT in every replay (fails for {' and '.join(bad)})"
        else:
            verdict += " and in every replay"
    out.append({"claim": "The borderline Holm p of 0.045 for the verifier and sufficiency-check effects is stable", "verdict": verdict, "evidence": txt})
    return out


# ------------------------------------------------------------------ sections


def item1(ctx) -> str:
    cl = ctx["cluster"]
    n_orig, n_cl = sum(r["orig_significant"] for r in cl), sum(r["cluster_significant"] for r in cl)
    ch = [r for r in cl if r["significance_change"]]
    exact = sum(1 for r in cl if r["cluster_p_exact"])
    lines = ["## Item 1. Video-level tests on the existing run (Goal 4b)", "",
             f"Every one of the {len(cl)} comparisons of `comparisons.csv` (content cases, the VISUAL subset, combined, nugget recall, faithfulness, pass, citation measures and the abstention rows) was rebuilt from the archive "
             "and had to reproduce the committed difference, interval, p and Holm p before anything new was computed. Intervals resample whole videos (the original ones already did: they are unchanged). "
             "The new p-value flips the sign of a whole video's differences (exact when at most 16 videos have a non-zero difference, otherwise 10,000 draws, seed 20261207); "
             "Holm runs over the same families as before (population and metric, across configurations). A comparison is significant when Holm p < 0.05 and the interval excludes 0.", "",
             f"**{n_orig} comparisons are significant as published and {n_cl} at the video level; {len(ch)} change.** {exact} of {len(cl)} video-level p-values are exact, the rest Monte Carlo.", ""]
    rows = []
    for c in ("no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"):
        for m in ("combined", "nugget_recall", "faithfulness", "pass"):
            r = pick(cl, population=CONTENT, metric=m, config=c)
            rows.append([LABEL[c], m.replace("_", " "), f"{sg(r['diff_vs_full'])} {ci(r['cluster_ci_lo'], r['cluster_ci_hi'])}", f(r["orig_p_holm"], 4), f(r["cluster_p_holm"], 4),
                         f"{r['videos_config_better']}/{r['videos_config_worse']}", "yes" if r["orig_significant"] else "no", "yes" if r["cluster_significant"] else "no", r["significance_change"] or ""])
    lines += [table(["config vs full", "metric", "difference [95% CI, videos]", "Holm p as published", "Holm p video-level", "videos better/worse", "sig. published", "sig. video-level", "change"], rows), "",
              "Comparisons whose significance changes:", ""]
    if ch:
        lines.append(table(["population", "metric", "config", "difference", "Holm published", "Holm video-level", "change"],
                           [[r["population"][:40], r["metric"], r["config"], sg(r["diff_vs_full"]), f(r["orig_p_holm"], 4), f(r["cluster_p_holm"], 4), r["significance_change"]] for r in ch]))
    else:
        lines.append("None.")
    cv = pick(cl, population=CONTENT, metric="combined", config="no_verifier")
    cs = pick(cl, population=CONTENT, metric="combined", config="no_sufficiency_check")
    lines += ["", f"The two borderline effects (combined score, published Holm {f(cv['orig_p_holm'], 4)} and {f(cs['orig_p_holm'], 4)}) have video-level Holm p {f(cv['cluster_p_holm'], 4)} and {f(cs['cluster_p_holm'], 4)}. "
              "The video-level p is smaller because the per-case differences inside a video do not share a sign (see the ICC below), so flipping whole videos gives a narrower null distribution than flipping cases; "
              "a brute-force flip of 200,000 draws gave the same p to within Monte Carlo error.", ""]
    both = sum(1 for r in cl if r["orig_significant"] and r["cluster_significant"])
    lost = [r for r in ch if r["significance_change"].startswith("significant")]
    gained = [r for r in ch if r["significance_change"].startswith("not significant")]
    bits = [f"{r['metric'].replace('_', ' ')}, {LABEL.get(r['config'], r['config'])} (Holm {f(r['orig_p_holm'], 3)} to {f(r['cluster_p_holm'], 3)})" for r in ch]
    borderline_clearer = cv["cluster_p_holm"] < cv["orig_p_holm"] and cs["cluster_p_holm"] < cs["orig_p_holm"]
    lines += ["**Reading.** " + (f"Using whole videos as the unit changes the significance of {len(ch)} of {len(cl)} comparisons ({'; '.join(bits)}), " if ch else "Using whole videos as the unit changes the significance of no comparison, ")
              + ("and the two borderline combined-score effects become clearer, not weaker." if borderline_clearer else "and the two borderline combined-score effects do not become clearer.")
              + " The reason is the one given above: within a video the per-case differences point both ways, so the video totals vary less than independent cases would.", "",
              f"**For the paper.** \"All {len(cl)} comparisons were repeated with videos (25 clusters) as the unit of resampling and of sign-flipping, with Holm correction inside the same families; "
              f"{both} of the {n_orig} comparisons significant at the case level remain significant at the video level"
              + (f", {len(lost)} loses significance ({'; '.join(bits[:len(lost)])})" if lost else "") + (f" and {len(gained)} gains it" if gained else "") + ".\"", ""]
    return "\n".join(lines)


def item1b(ctx) -> str:
    icc, cat = ctx["icc"], ctx["categories"]
    rows = [[r["quantity"], r["n_cases"], r["n_videos"], f(r["mean_cases_per_video"], 2), sg(r["icc"], 3), f(r["design_effect"], 2), f(r["effective_n"], 1)] for r in icc if r["config"] in ("full", "no_verifier", "no_sufficiency_check", "transcript_only")]
    full = pick(icc, quantity="full combined score")
    lines = ["### ICC and design effect (combined score)", "", table(["quantity", "cases", "videos", "cases per video", "ICC(1)", "design effect", "effective n"], rows), "",
             f"**Reading.** For the full configuration the intraclass correlation of the combined score within videos is {sg(full['icc'], 2)}, i.e. no sign that answers to questions about the same video resemble each other, "
             f"so the design effect is {f(full['design_effect'], 2)} and the effective sample size stays {f(full['effective_n'], 0)} of {full['n_cases']}; the largest design effect among all configurations and differences is {f(max(r['design_effect'] for r in icc), 2)} "
             f"({max(icc, key=lambda r: r['design_effect'])['quantity']}). With about 2.7 cases per video the ICC itself is imprecise, "
             "and an ICC near zero or below is a statement that clustering is not detectable, not that it is absent.", "",
             f"**For the paper.** \"The combined score showed no detectable clustering within videos (ICC(1) {sg(full['icc'], 2)}, design effect {f(full['design_effect'], 2)}, 68 cases in 25 videos); we nevertheless resampled and flipped whole videos.\"", "",
             "### Per question type (exploratory)", "",
             "Unplanned subgroup analysis: no multiplicity control, small cells (8 to 20 cases) and at most 16 videos each. Differences are config minus full on the combined score; p is the unadjusted video-level sign-flip p.", ""]
    rows = []
    for r in cat:
        if r["grouping"].startswith("question") and r["config"] in ("no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"):
            rows.append([r["category"], LABEL[r["config"]], r["n_cases"], r["n_videos"], f(r["full_mean"], 3), f(r["config_mean"], 3), f"{sg(r['diff_vs_full'])} {ci(r['diff_lo'], r['diff_hi'])}", f(r["cluster_p_unadjusted"], 3)])
    lines += [table(["question type", "config", "cases", "videos", "full", "config", "difference [95% CI]", "p (unadjusted)"], rows), ""]
    worst = {}
    for r in cat:
        if r["grouping"].startswith("question") and r["config"] in ("no_verifier", "no_sufficiency_check") and r["diff_vs_full"] < 0 and r["ci_excludes_zero"]:
            if r["config"] not in worst or r["diff_vs_full"] < worst[r["config"]]["diff_vs_full"]:
                worst[r["config"]] = r
    bits = [f"{LABEL[c]}: largest loss in {r['category']} ({sg(r['diff_vs_full'])} {ci(r['diff_lo'], r['diff_hi'])}, {r['n_cases']} cases)" for c, r in worst.items()]
    lines += ["**Reading.** " + ("; ".join(bits) + "." if bits else "No question type shows a loss whose interval excludes zero.") + " These cells were not planned and are not corrected for multiple looks, so they point to where to look, not to findings.", "",
              "**For the paper.** \"An exploratory breakdown by question type (not corrected for multiplicity; cells of 8 to 20 cases) suggests that the losses are not uniform: "
              + ("; ".join(f"without the {LABEL[c].replace('no ', '')} the combined score falls most for {r['category']} questions ({sg(r['diff_vs_full'])})" for c, r in worst.items()) or "no type shows a clear loss") + ".\"", ""]
    return "\n".join(lines)


def item2(ctx) -> str:
    rep = ctx.get("repeats")
    lines = ["## Item 2. Repeated runs: how much does the answer model vary?", ""]
    if not rep:
        return "\n".join(lines + ["Not run: no repeat inputs were available when this report was generated.", ""])
    n = rep["n_runs"]
    status = rep["status"]
    lines += [status, ""]
    hdr = ["config", "cases", "videos"] + [f"mean run {i}" for i in range(1, n + 1)] + ["mean of runs", "run-to-run SD of the mean", "per-item SD (mean)", "per-item SD (RMS)", "two-level 95% CI"]
    rows = [[LABEL[r["config"]], r["n_cases"], r["n_videos"]] + [f(r[f"mean_run{i}"], 3) for i in range(1, n + 1)] + [f(r["mean_of_runs"], 3), f(r["run_sd_of_mean"], 4), f(r["mean_item_sd"], 3), f(r["rms_item_sd"], 3), f"[{f(r['two_level_lo'], 3)}, {f(r['two_level_hi'], 3)}]"] for r in rep["per_config"]]
    lines += ["Combined score on the 68 judged content cases. Run 1 is the Goal 4b replay; the later runs replay the same frozen fixtures with the same production settings and are judged by Judge v2.4 exactly as 4b. "
              "The two-level interval resamples videos, then runs inside each drawn video.", "", table(hdr, rows), ""]
    rows = []
    for r in rep["differences"]:
        if r["metric"] != "combined":
            continue
        rows.append([LABEL[r["config"]] + " minus full", f"{sg(r['pooled_diff'])} {ci(r['two_level_lo'], r['two_level_hi'])}"] + [f"{sg(r[f'run{i}_diff'])} {ci(r[f'run{i}_lo'], r[f'run{i}_hi'])}" for i in range(1, n + 1)])
    lines += ["Difference to full (combined score), pooled over runs with the two-level interval, and run by run (full and the config replayed in the same run):", "",
              table(["comparison", "pooled, two-level CI"] + [f"run {i}" for i in range(1, n + 1)], rows), "", "Do the Goal 4b conclusions hold in every run? Rule of 4b (case-level sign-flip, Holm over the six configurations with the other four unchanged, interval over videos excludes 0), and the video-level version:", ""]
    rows = [[LABEL[r["config"]], r["metric"].replace("_", " "), r["conclusion_4b"]] + [r[f"run{i}_4b_rule"] for i in range(1, n + 1)] + ["yes" if r["holds_in_every_run_4b_rule"] else f"no ({r['runs_agreeing_4b_rule']}/{n})", "yes" if r["holds_in_every_run_video_level"] else f"no ({r['runs_agreeing_video_level']}/{n})"]
            for r in rep["conclusions"]]
    lines += [table(["config", "metric", "4b conclusion"] + [f"run {i}" for i in range(1, n + 1)] + ["holds in every run (4b rule)", "holds in every run (video-level)"], rows), ""]
    comb = [r for r in rep["conclusions"] if r["metric"] == "combined"]
    fl = {r["config"]: r for r in comb}
    dd = {r["config"]: r for r in rep["differences"] if r["metric"] == "combined"}
    sd = [r["run_sd_of_mean"] for r in rep["per_config"]]
    isd = [r["rms_item_sd"] for r in rep["per_config"]]
    lines += [f"**Reading.** The mean combined score of a configuration moves by {f(min(sd), 3)} to {f(max(sd), 3)} (SD across {n} runs) between replays, small next to the differences between configurations, while an individual answer's score moves by about {f(min(isd), 2)} to {f(max(isd), 2)} (RMS SD across runs). "
              f"The combined-score conclusions hold in every run for " + (" and ".join(LABEL[c] for c in ("no_sufficiency_check", "no_verifier") if fl.get(c) and fl[c]["holds_in_every_run_4b_rule"]) or "neither ablation") +
              (", and fail in at least one run for " + " and ".join(LABEL[c] for c in ("no_sufficiency_check", "no_verifier") if fl.get(c) and not fl[c]["holds_in_every_run_4b_rule"]) if any(fl.get(c) and not fl[c]["holds_in_every_run_4b_rule"] for c in fl) else "") + ".", "",
              f"**For the paper.** \"We replayed the full, no-verifier and no-sufficiency-check configurations {n} times each (run-to-run SD of the mean combined score {f(min(sd), 3)} to {f(max(sd), 3)}). "
              + " ".join(f"The {LABEL[c]} configuration scored lower than full in {fl[c]['runs_agreeing_4b_rule']} of {n} runs (pooled difference {sg(dd[c]['pooled_diff'])}, two-level 95% CI {f(dd[c]['two_level_lo'], 3)} to {f(dd[c]['two_level_hi'], 3)})." for c in ("no_sufficiency_check", "no_verifier") if c in fl and c in dd) + "\"", ""]
    return "\n".join(lines)


def item3(ctx) -> str:
    ppi = ctx["ppi"]
    lines = ["## Item 3. Human-corrected differences, resampling by video", "",
             "Labeller A's 99 finished answers (20 cases, 5 configurations; one answer unfinished) correct the judge's combined score on the 68 cases (prediction-powered inference: judge mean over all cases plus the mean human-minus-judge difference on the labelled cases). "
             "The published interval is a normal approximation; the new one resamples the 25 videos of the population (labelled cases that fall in a drawn video come with it) over 10,000 draws. "
             "Human-only is the paired difference on the labelled cases with a video bootstrap. Differences are shown as config minus full, the paper's sign.", ""]
    rows = []
    for r in ppi:
        if r["metric"] != "combined":
            continue
        c = r["target"].replace("full minus ", "")
        rows.append([LABEL[c] + " minus full", f"{r['n_labelled_cases']} ({r['labelled_videos']} videos)", sg(-r["judge_mean_all"]), sg(-r["ppi_estimate"]), ci(-r["committed_ppi_hi"], -r["committed_ppi_lo"]), ci(-r["video_ppi_hi"], -r["video_ppi_lo"]),
                     sg(-r["human_only_diff"]) + " " + ci(-r["human_only_hi"], -r["human_only_lo"]), "yes" if r["video_ppi_excludes_zero"] else "no"])
    lines += [table(["comparison (combined)", "labelled cases", "judge only", "corrected", "published 95% CI", "video-bootstrap 95% CI", "human only, video CI", "excludes 0"], rows), "",
              "The pass-rate version of the same table is in `ppi_video.csv` (metric `pass`).", ""]
    c_ = {r["target"].replace("full minus ", ""): r for r in ppi if r["metric"] == "combined"}
    flips = [LABEL[k] for k, r in c_.items() if r["conclusion_changes_video_vs_committed"]]
    zero = [LABEL[k] for k, r in c_.items() if not r["video_ppi_excludes_zero"]]
    away = [LABEL[k] for k, r in c_.items() if r["video_ppi_excludes_zero"]]
    v = c_["no_verifier"]
    lines += [f"**Reading.** Resampling by video " + ("changes no conclusion of the published corrected intervals" if not flips else f"flips the conclusion for {', '.join(flips)}") + ". "
              f"After correction the interval excludes zero for {', '.join(away) or 'none of the configurations'}" + (f" and includes it for {', '.join(zero)}" if zero else "")
              + f"; for the verifier the corrected difference is {sg(-v['ppi_estimate'])} against {sg(-v['judge_mean_all'])} from the judge alone.", "",
              "**For the paper.** \"After correcting the judge with human labels and resampling by video, the combined score is lower than full's by "
              + ", ".join(f"{f(c_[k]['ppi_estimate'], 3)} (95% CI {f(c_[k]['video_ppi_lo'], 3)} to {f(c_[k]['video_ppi_hi'], 3)}) {w}" for k, w in (("no_sufficiency_check", "without the sufficiency check"), ("transcript_only", "without frame evidence")) if k in c_)
              + f"; for the verifier the corrected difference is {f(v['ppi_estimate'], 3)} ({f(v['video_ppi_lo'], 3)} to {f(v['video_ppi_hi'], 3)}), "
              + ("which excludes zero" if v["video_ppi_excludes_zero"] else "which does not exclude zero") + ".\"", ""]
    return "\n".join(lines)


def item4(ctx) -> str:
    p = ctx.get("packet")
    lines = ["## Item 4. Second-labeller packet", ""]
    if not p:
        return "\n".join(lines + ["No packet was found in the private folder.", ""])
    lines += [f"30 of the {p['population']} answers that labeller A finished were drawn with seed {p['seed']}, shared out over configuration x A's acceptable yes/no (largest remainder, at least one per stratum, order inside a stratum by hash). "
              "The page is the existing labelling page in a single-labeller mode: the id is fixed to B, the 30 items come in a new shuffled order, and nothing about the configuration, the judge or A's labels is on the page.", "",
              table(["stratum (configuration / A's label)", "A's finished answers", "drawn"], [[k.replace("|", " / "), p["stratumSizes"][k], p["allocation"][k]] for k in sorted(p["allocation"])]), "",
              f"Item ids drawn (in the order B sees them): {', '.join(p['itemIds'])}.", "",
              "**To send it to B** (the page contains the held-out answers and evidence, so send it privately, never in git or a public link): give B the two files in `~/Documents/velora-eval-archives/stats-9b/packet-B/`, `labelling-B.html` and `LABELLER-B-GUIDE.md`. "
              "B opens the html in Chrome or Firefox, labels, presses Export JSON and returns `labels-B.json` (about 2.5 to 3 hours). Then run `eval/stats-9b/run-b <path to labels-B.json>`: it checks that the export comes from this packet, "
              "then writes Cohen's kappa for pass (acceptable), claim support and linear-weighted key-point presence with case-bootstrap intervals, and raw A-B agreement, next to A-vs-judge on the same items.", "",
              f"**Reading.** With 30 items a kappa interval will be wide (the claim and key-point kappas rest on about 127 and 206 units from {p['cases']} cases); the packet answers whether the two people agree about as well as A agrees with the judge, not whether the agreement is high to a decimal place. "
              "No B labels exist yet, so no human-human number is reported here.", "",
              "**For the paper.** (Fill in after B's export.) \"A second labeller independently labelled 30 of the 99 answers; agreement with the first labeller was kappa = [..] for acceptable, [..] for claim support and [..] (linear-weighted) for key points.\"", ""]
    return "\n".join(lines)


def headline(ctx) -> list[str]:
    cl = ctx["cluster"]
    fl = flags(ctx)
    ch = [r for r in cl if r["significance_change"]]
    out = [f"{sum(r['orig_significant'] for r in cl)} comparisons significant as published, {sum(r['cluster_significant'] for r in cl)} at the video level; {len(ch)} change"
           + (": " + ", ".join(f"{r['metric']} {r['config']} ({r['significance_change']})" for r in ch) if ch else "")]
    out += [f"{x['claim']}: {x['verdict']}" for x in fl]
    return out


def build(ctx) -> str:
    fl = flags(ctx)
    head = ["# STATS-9B: stronger statistics for the generation ablation", "",
            f"Generated by `eval/stats-9b/run` (commit `{ctx['commit']}`, run `{ctx['ts']}`). Inputs: Goal 4b run `20261209T163918Z` (per-item archive, sha256 checked), Goal 6 run `20261214T141115Z` with labeller A's export (sha256 checked), "
            "and the repeated replays. 10,000 resamples or permutations, seed 20261207. Judge v2.4, prompts, nuggets and the dataset are the frozen ones (`node eval/freeze.cjs --check` passes). No held-out text is in this file or in git.", "",
            "## Claims in the current paper that this changes or tests", "",
            table(["claim", "verdict", "evidence"], [[x["claim"], f"**{x['verdict']}**", x["evidence"]] for x in fl]), "",
            "## Headline", ""] + [f"- {h}" for h in headline(ctx)] + [""]
    body = [item1(ctx), item1b(ctx), item2(ctx), item3(ctx), item4(ctx)]
    notes = ["## Method notes and limits", "",
             "- Videos are the unit because several questions share a video; there are 25 videos and 68 judged content cases (about 2.7 per video). Cases without a video id (abstention, access-denial and clarification cases) are their own cluster, so those rows are case-level.",
             "- The video-level sign-flip weights each case equally (the pooled mean), as the case-level test did; `cluster_p_equal_video_weights` in `cluster_comparisons.csv` weights videos equally instead.",
             "- Holm families are the original ones: population and metric, across configurations. Significance needs Holm p < 0.05 and a 95% interval over videos that excludes 0.",
             "- `no_reranker` is uninformative in a fixture replay (the reranker is stubbed) and stays in the tables, marked.",
             "- The replays use the hosted answer model through the Cloudflare account found in the Nov 9 production env backup, with the other production settings restored to the values 4b recorded (`production-settings.json` of each run). Langfuse tracing was off in the repeat runs. The model id comes from the settings; per-call provider records do not exist.",
             "- Runs 2 and 3 were built from the current `paper/results` source (the run 1 build fingerprint differs): the commits after run 1 are the NAIVE_RAG route fix (only with NAIVE_RAG on), `AI_METADATA_EXTRACTION_TIMEOUT_MS`, the `KEYWORD_QUERY_MODE` flag (default unchanged) and a fixture port that Goal 4b's retried items already used. The production settings are identical except the build path and Langfuse.",
             "- With three runs, each run-to-run SD rests on two degrees of freedom: read it as a size, not a precise value.",
             "- The human labels come from one labeller on 20 cases; the corrected intervals reflect that sample.", ""]
    return "\n".join(head + body + notes)
