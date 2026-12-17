"""T4 judge reliability, T5 freshness, T6 consistency and faults, T7 transcription."""
from __future__ import annotations

import sys

import paperlib as P
from paperlib import CI, NA, Lab, Num, Table, derived, esc, use

sys.path.insert(0, str(P.REPO / "eval" / "stats"))
from velora_stats import wilson_interval  # noqa: E402

NOISE_ROWS = [
    ("fixed answers: Judge v2 (with re-judging) minus old", "fixed answers, 5 repeats of the judge"),
    ("fixed answers: control minus old (model only)", "control: old prompts on the v2 model, fixed answers"),
    ("identical t0 regenerations (86 cases, judge noise): Judge v2 (single judgement) minus old", "identical regenerations, judge only (86 cases)"),
    ("t0 regenerations (generation + judge noise): Judge v2 (single judgement) minus old", "regenerated at t=0, generation and judge"),
    ("t0.7 regenerations (generation + judge noise): Judge v2 (single judgement) minus old", "regenerated at t=0.7, generation and judge"),
]


def _j(run, fname, path, value, digits=3, rate=False):
    return run.jnum(fname, path, value, digits, rate)


def t4a_noise(reg, runs) -> Table:
    r = runs["judge_report"]
    s = r.json("summary.json")
    cols = ["Condition", "Items", "RMS SD, old", "RMS SD, v2", "v2 minus old [CI]", "Pass flips, old", "Pass flips, v2", "v2 minus old [CI]"]
    note = (r"Per-item standard deviation of the score across repeated judgements (root mean square over items), the old judge (\texttt{claude-haiku-5-5}, default sampling) against Judge v2.4 "
            r"(\texttt{claude-haiku-4-5-20251001}, temperature 0). A pass flip is an item whose pass/fail changes between repeats. Differences are paired over items with a bootstrap 95\% interval; "
            r"negative means v2 is less noisy. The control row separates model from method (old prompts on the v2 model). "
            r"Where generation varies as well (regenerated answers), the RMS SD difference includes 0: v2 is not shown to be less noisy there. Source: judge-v2-report \texttt{summary.json}.")
    t = Table("T4A", "Judge noise: Judge v2 against the old judge, 100 development answers.", cols, "lccccccc", reg, note, wide=True)
    for key, label in NOISE_ROWS:
        c = s["comparisons"][key]
        pre = f"comparisons[{key}]"
        a, b = c["rmsSd"], c["rmsSd"]
        cells = [Lab(label), _j(r, "summary.json", pre + ".items", c["items"], 0),
                 _j(r, "summary.json", pre + ".rmsSd.b", c["rmsSd"]["b"]), _j(r, "summary.json", pre + ".rmsSd.a", c["rmsSd"]["a"]),
                 CI(_j(r, "summary.json", pre + ".rmsSd.diff", c["rmsSd"]["diff"]), _j(r, "summary.json", pre + ".rmsSd.lo", c["rmsSd"]["lo"], 3),
                    _j(r, "summary.json", pre + ".rmsSd.hi", c["rmsSd"]["hi"], 3), bold=c["rmsSd"]["hi"] < 0, ci_digits=3),
                 _j(r, "summary.json", pre + ".flipRate.b", c["flipRate"]["b"], 2, True), _j(r, "summary.json", pre + ".flipRate.a", c["flipRate"]["a"], 2, True),
                 CI(_j(r, "summary.json", pre + ".flipRate.diff", c["flipRate"]["diff"], 2), _j(r, "summary.json", pre + ".flipRate.lo", c["flipRate"]["lo"], 2),
                    _j(r, "summary.json", pre + ".flipRate.hi", c["flipRate"]["hi"], 2), bold=c["flipRate"]["hi"] < 0, digits=2)]
        t.add_row(label[:18], cells)
    return t


HH_QUANTITIES = [("answer acceptable (yes/no)", "A vs B: acceptable (yes/no)"), ("pass derived from human scores (combined >= 0.7)", "A vs B: human-derived pass"),
                 ("claim support (supported / not supported)", "A vs B: claim supported"), ("key point presence, linear-weighted (absent < partial < present)", "A vs B: key point present, weighted")]


def _human_human_rows(t, runs) -> None:
    """Human A against human B (stats-9b run-b); reads "pending" only when no such run is registered."""
    ab = runs.get("s9b_ab")
    if ab is None:
        pend = f"{runs['s9b'].rel}/packet_sample.json (the 30-answer packet for labeller B exists; B's export does not)"
        runs["s9b"].json("packet_sample.json")
        for q, label in HH_QUANTITIES:
            t.add_row("hh" + label[7:12], [Lab(label), NA("pending", pend), NA("pending", pend)])
    else:
        agb = ab.csv("agreement_AB.csv")
        for q, label in HH_QUANTITIES:
            r = agb.one(pair="human A vs human B", quantity=q, scope="all_items")
            t.add_row("hh" + label[7:12], [Lab(label), CI(r.n("kappa"), r.n("kappa_lo", 2), r.n("kappa_hi", 2), digits=2), r.n("raw_agreement", 2, True)])


def t4b_agreement(reg, runs) -> Table:
    h, jury = runs["human"], runs["jury"]
    ag, sc, rk, ppi = h.csv("agreement.csv"), h.csv("scores_by_config.csv"), h.csv("ranking.csv"), h.csv("ppi.csv")
    cols = ["Comparison", "Estimate [95\\% CI]", "Raw agreement, or the judge's own value"]
    note = (r"Labeller A (the author) labelled 99 of 100 answers and a second labeller (B, a classmate) all 100 (20 cases, five configurations each); the A--B rows use the 99 answers both finished. "
            r"Cohen's $\kappa$ (linearly weighted for the three-level key points); intervals resample whole cases. Judge pass is combined $\geq0.7$. "
            r"The Claude--GPT juror row is a different data set (the 100 development cases) and has no interval. Corrected pass difference: "
            r"the judge's difference on all 68 cases plus the mean human-minus-judge difference on labelled cases (prediction-powered inference), with labeller A's labels. "
            r"Sources: human-calibration, judge-v2-jury, stats-9b.")
    t = Table("T4B", "Judge reliability: agreement of the judge with a human labeller and with a second LLM.", cols, "lcc", reg, note, wide=False)
    j = jury.json("summary.json")["agreement"][0]
    t.span("Context: two LLM jurors on the 100 development cases")
    kap = jury.jnum("summary.json", "agreement[0].kappa.kappa", j["kappa"]["kappa"], 3)
    obs = jury.jnum("summary.json", "agreement[0].kappa.observed", j["kappa"]["observed"], 2, True)
    t.add_row("jury", [Lab("Claude vs GPT, pass/fail $\\kappa$", True), kap, obs])
    t.rule()
    t.span("Human A against the judge (99 answers, 20 cases)")
    for q, label in (("answer acceptable (human yes/no) vs judge pass", "acceptable (yes/no) vs judge pass"),
                     ("pass derived from human scores (combined >= 0.7) vs judge pass", "human-derived pass vs judge pass"),
                     ("claim support (supported / not supported)", "claim supported, 429 claims"),
                     ("nugget presence (absent < partial < present)", "key point present, 692 key points")):
        r = ag.one(pair="human A vs judge", quantity=q, scope="all_items")
        t.add_row(label[:14], [Lab(label), CI(r.n("kappa"), r.n("kappa_lo", 2), r.n("kappa_hi", 2), digits=2), r.n("raw_agreement", 2, True)])
    t.rule()
    t.span("Human B against the judge (100 answers, 20 cases)")
    for q, label in (("answer acceptable (human yes/no) vs judge pass", "B: acceptable (yes/no) vs judge pass"),
                     ("claim support (supported / not supported)", "B: claim supported"),
                     ("nugget presence (absent < partial < present)", "B: key point present")):
        r = ag.one(pair="human B vs judge", quantity=q, scope="all_items")
        t.add_row("b" + label[3:9], [Lab(label), CI(r.n("kappa"), r.n("kappa_lo", 2), r.n("kappa_hi", 2), digits=2), r.n("raw_agreement", 2, True)])
    t.rule()
    t.span("Human A against human B (99 answers both finished)")
    _human_human_rows(t, runs)
    t.rule()
    t.span("Scores and ranking of the five configurations")
    all_ = sc.one(human="A", config="all configs")
    t.add_row("spearman", [Lab("Spearman $\\rho$, combined score, human vs judge", True), CI(all_.n("spearman_combined", 2), all_.n("spearman_lo", 2), all_.n("spearman_hi", 2), digits=2), NA("--", h.rel + "/scores_by_config.csv")])
    kt = rk.one(human="A", kind="kendall_tau_b")
    sp = rk.one(human="A", kind="pairs_same_sign")
    t.add_row("tau", [Lab("Kendall $\\tau_b$ of the configuration ranking", True), kt.n("tau", 2), NA("--", h.rel + "/ranking.csv")])
    t.add_row("pairs", [Lab("Configuration pairs (of 10) with the same sign for human and judge"), sp.n("same_sign_pairs", 0), sp.n("pairs", 0)])
    fl = sc.one(human="A", config="full")
    t.add_row("passj", [Lab("Pass rate, full configuration, judge"), fl.n("judge_pass", 2, True), NA("--", h.rel + "/scores_by_config.csv")])
    t.add_row("passh", [Lab("Pass rate, full configuration, human A"), fl.n("human_pass", 2, True), NA("--", h.rel + "/scores_by_config.csv")])
    t.add_row("passgap", [Lab("Judge minus human pass rate, full configuration (20 cases)"), CI(fl.n("bias_pass", 2), fl.n("bias_pass_lo", 2), fl.n("bias_pass_hi", 2), digits=2, bold=True), NA("--", h.rel + "/scores_by_config.csv")])
    t.rule()
    t.span("Pass-rate difference from full, judge against human-corrected (full minus configuration)")
    for cfg in ("no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"):
        p = ppi.one(human="A", metric="pass", target=f"full minus {cfg}")
        t.add_row("pd_" + cfg, [Lab(f"full minus {cfg.replace('_', ' ')}: corrected"), CI(p.n("ppi_estimate", 2), p.n("ppi_lo", 2), p.n("ppi_hi", 2), digits=2, bold=p.n("ppi_lo").value > 0 or p.n("ppi_hi").value < 0),
                                p.n("judge_mean_all", 2)])
    return t


# ------------------------------------------------------------------------------------------------------------------ T5 freshness
GROUPS = ["100 s clips", "5-9 min clips", "15-60 min talks"]


def _fresh_row(t, group, series):
    return t.one(group=group, series=series)


def _ci_or_na(row, v, lo, hi, digits=1, label="none indexed"):
    if row.has(v) and row.has(lo):
        return CI(row.n(v, digits), row.n(lo, digits), row.n(hi, digits), digits=digits, ci_digits=digits)
    return row.na(label, v)


def t5_freshness(reg, runs) -> Table:
    b = runs["stream_5b"]
    tab = b.csv("table_before_after.csv")
    cols = ["Videos", "Series", "Indexed (success, Wilson)", "Playable p50 [CI]", "Playable p95", "Searchable p50 [CI]", "Searchable p95"]
    note = (r"Seconds from the reel row's creation. Playable: the media-completion event; searchable: the first 200\,ms probe tick at which readers can see the reel. "
            r"p50 interval: bootstrap 95\% (10\,000 resamples); success rate: indexed attempts over attempts with a Wilson 95\% interval; failed attempts count and are never dropped. "
            r"'Before' is the first Goal 5 run (build before the fix); 'after' is the first attempt on the deployed fixed build (Goal 5b), one upload at a time. "
            r"Attempts per row are in the Indexed column's source; the talks group gained videos after the fix, so only the 'same videos' row is a like-for-like pair. "
            r"The final-build block repeats the 'after' rows for the two 5c arms (Groq, then Cloudflare; the timing of the one reel interrupted in each arm is in the run's \texttt{excluding-interrupted-reel} tables); "
            r"paired shifts between arms and the exact McNemar tests for indexing are in T5B and T5C. "
            r"Source: streaming 5b, 5c-groq and 5c-cloudflare \texttt{table\_before\_after.csv} (the 5b before rows are the first run's).")
    t = Table("T5", "Time to playable and searchable, before and after the fix, by video length.", cols, "llccccc", reg, note, wide=True)
    series = [("before fix (Goal 5 first run)", "before"), ("after fix, same videos as before only", "after, same videos")]
    for g in GROUPS:
        for s, label in series + ([("after fix, first attempt per video", "after, all videos")] if g == "15-60 min talks" else []):
            r = tab.one(group=g, series=s)
            k, n = r.n("indexed", 0), r.n("attempts", 0)
            w = wilson_interval(int(k.value), int(n.value))
            how = f"wilson_interval({k.src}, {n.src})"
            succ = CI(derived(k.value / n.value, how, b.rel, 2, True), derived(w["lo"], how + " lo", b.rel, 2, True), derived(w["hi"], how + " hi", b.rel, 2, True), digits=2, ci_digits=2)
            sp95 = r.n("searchable_p95_s", 1) if r.has("searchable_p95_s") else r.na("none indexed", "searchable_p95_s")
            t.add_row(f"{g[:6]}.{label[:6]}", [Lab(g), Lab(label), succ,
                                               _ci_or_na(r, "playable_p50_s", "playable_p50_ci_lo", "playable_p50_ci_hi"), r.n("playable_p95_s", 1),
                                               _ci_or_na(r, "searchable_p50_s", "searchable_p50_ci_lo", "searchable_p50_ci_hi"), sp95])
    # final build (Goal 5c): both transcription arms, the same series as the 5b rows
    t.rule()
    t.span("Final build (Goal 5c), the two arms run one after the other: Groq, then Cloudflare")
    for rk, arm in (("stream_5c_groq", "Groq"), ("stream_5c_cf", "Cloudflare")):
        run = runs[rk]
        ftab = run.csv("table_before_after.csv")
        for g in GROUPS:
            for s_, label in [("after fix, same videos as before only", f"final, {arm}, same videos")] + ([("after fix, first attempt per video", f"final, {arm}, all videos")] if g == "15-60 min talks" else []):
                r = ftab.one(group=g, series=s_)
                k, n = r.n("indexed", 0), r.n("attempts", 0)
                w = wilson_interval(int(k.value), int(n.value))
                how = f"wilson_interval({k.src}, {n.src})"
                succ = CI(derived(k.value / n.value, how, run.rel, 2, True), derived(w["lo"], how + " lo", run.rel, 2, True), derived(w["hi"], how + " hi", run.rel, 2, True), digits=2, ci_digits=2)
                sp95 = r.n("searchable_p95_s", 1) if r.has("searchable_p95_s") else r.na("none indexed", "searchable_p95_s")
                t.add_row(f"{rk[-4:]}.{g[:6]}.{label[-10:]}", [Lab(g), Lab(label), succ,
                                                           _ci_or_na(r, "playable_p50_s", "playable_p50_ci_lo", "playable_p50_ci_hi"), r.n("playable_p95_s", 1),
                                                           _ci_or_na(r, "searchable_p50_s", "searchable_p50_ci_lo", "searchable_p50_ci_hi"), sp95])
    return t


# --------------------------------------------------------------------------------------------------------------- T6 consistency
def _fault_block(t, run, tag, label):
    fs = run.csv("fault_scenarios.csv")
    t.span(label)
    for d in fs.rows:
        name = d["scenario"]
        row = fs.one(scenario=name)
        control = name == "control"
        tp = row.n("timeP50", 1) if row.has("timeP50") else row.na("n/a", "timeP50")
        tm = row.n("timeMax", 1) if row.has("timeMax") else row.na("n/a", "timeMax")
        div = row.n("divergenceAfterRecovery", 0) if row.has("divergenceAfterRecovery") else row.na("n/a", "divergenceAfterRecovery")
        t.add_row(f"{tag}.{name}", [Lab(("control (planted defect, must be detected)" if control else name.replace("_", " "))),
                                   row.n("trials", 0), row.n("recovered", 0), row.n("probes", 0), row.n("probeViolations", 0), div, tp, tm])


def t6_faults(reg, runs) -> Table:
    cols = ["Scenario", "Trials", "Recovered", "Probes", "Violations", "Divergence", "Time p50 (s)", "Time max (s)"]
    note = (r"Each trial runs one fault while a reel is indexed and polls the database (SQL probe every 0.2\,s) and the vector store (Qdrant probe) for a state a reader should never see. "
            r"Violations: probes that saw an inconsistent state; divergence: differences between the database and Qdrant after recovery. Time is publish-to-searchable for baseline and duplicate, "
            r"fault-to-consistent for the others (see source). The control plants a defect on purpose to show the detectors can fire; its detection is not a violation of the system. "
            r"The second block repeats the scenarios on the build with the retry fix (the persist, projection and activation code is unchanged). "
            r"Faults do not cover transcription: the speech-to-text call is never faulted. Sources: streaming first run and 5c-fault \texttt{fault\_scenarios.csv}.")
    t = Table("T6A", "Consistency under faults: scenarios, trials, violations, divergence and recovery.", cols, "lccccccc", reg, note, wide=True)
    _fault_block(t, runs["stream_first"], "first", "Build before the fix (Goal 5)")
    t.rule()
    _fault_block(t, runs["stream_5c_fault"], "fixed", "Build with the retry fix (Goal 5c)")
    return t


def t6_probes(reg, runs) -> Table:
    cols = ["Run (all attempts)", "SQL probes", "SQL violations", "Qdrant probes", "Qdrant violations"]
    note = (r"Probes taken while reels were indexed during the freshness runs: a PostgreSQL probe every 0.2\,s per reel and a Qdrant probe inside the indexer container. "
            r"A violation is a probe that saw a reel as searchable in one store but not the other, or a state the activation rules forbid. Sums over the three length groups of the "
            r"'all attempts' series; the before row uses the first run's probes (Qdrant probes were not taken then, which is why that count is 0). Sources: each run's \texttt{table\_before\_after.csv}.")
    t = Table("T6B", "Consistency probes during the freshness runs.", cols, "lcccc", reg, note, wide=False)
    specs = [("stream_5b", "before fix (Goal 5 first run)", "before the fix (first run)"), ("stream_5b", "after fix, all attempts incl. repeats", "after the fix, Goal 5b"),
            ("stream_5c_groq", "after fix, all attempts incl. repeats", "fixed build, Groq (5c)"), ("stream_5c_cf", "after fix, all attempts incl. repeats", "fixed build, Cloudflare (5c)")]
    for rk, series, label in specs:
        run = runs[rk]; tab = run.csv("table_before_after.csv")
        cells = [Lab(label)]
        for col in ("sql_probes", "sql_violations", "qdrant_probes", "qdrant_violations"):
            vals = [tab.one(group=g, series=series).n(col, 0) for g in GROUPS]
            cells.append(derived(sum(v.value for v in vals), "sum of " + "; ".join(v.src for v in vals), run.rel, 0))
        t.add_row(label[:10], cells)
        if rk == "stream_5b" and series.startswith("before"):
            if cells[3].value != 0:
                raise P.BuildError("T6B note says no Qdrant probes were taken in the first run, but the data have some")
    return t
