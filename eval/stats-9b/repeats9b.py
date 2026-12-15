"""Goal 9B item 2: repeated replays of full, no_sufficiency_check and no_verifier (run 1 = Goal 4b, runs 2 and 3 = new)."""
from __future__ import annotations

from common9b import G, RESAMPLES, SEED, S, X

REPEATED = ["full", "no_sufficiency_check", "no_verifier"]
METRICS = {"combined": "combined", "nugget_recall": "nuggetRecall", "faithfulness": "faithfulness", "pass": "pass"}
CONTENT = "68 judged content cases"


def _value(rec: dict, metric: str):
    v = rec.get(METRICS[metric])
    return None if v is None else float(v)


def aligned(runs: list[dict], config: str, metric: str, partner: str | None = None):
    """The cases that have a value in every run (for config, and for partner when given). Returns case ids, videos and matrices[run][case]."""
    sets = []
    for run in runs:
        keys = {c for c, r in run[config].items() if r.get("judgedType") and _value(r, metric) is not None}
        if partner:
            keys &= {c for c, r in run[partner].items() if r.get("judgedType") and _value(r, metric) is not None}
        sets.append(keys)
    cases = sorted(set.intersection(*sets))
    video = {c: runs[0][config][c]["cluster"] for c in cases}
    return cases, [video[c] for c in cases], [[_value(run[config][c], metric) for c in cases] for run in runs]


def per_config_rows(runs: list[dict], *, resamples: int = RESAMPLES, seed: int = SEED, metric: str = "combined") -> list[dict]:
    rows = []
    for cfg in REPEATED:
        cases, cl, mat = aligned(runs, cfg, metric)
        var = G.run_variability(mat)
        ci = G.two_level_bootstrap(mat, cl, resamples=resamples, seed=seed)
        row = {"config": cfg, "metric": metric, "n_cases": len(cases), "n_videos": ci["units"], "runs": len(runs)}
        for i, m in enumerate(var["run_means"], 1):
            row[f"mean_run{i}"] = m
        row.update(mean_of_runs=var["mean_of_runs"], run_sd_of_mean=var["run_sd_of_mean"], run_range=max(var["run_means"]) - min(var["run_means"]),
                   mean_item_sd=var["mean_item_sd"], rms_item_sd=var["rms_item_sd"], two_level_lo=ci["lo"], two_level_hi=ci["hi"])
        rows.append(row)
    return rows


def difference_rows(runs: list[dict], *, resamples: int = RESAMPLES, seed: int = SEED) -> list[dict]:
    """full minus each repeated config: pooled over runs with the two-level bootstrap, and run by run."""
    rows = []
    for metric in METRICS:
        for cfg in REPEATED[1:]:
            cases, cl, a = aligned(runs, "full", metric, partner=cfg)
            _, _, b = aligned(runs, cfg, metric, partner="full")
            two = G.two_level_bootstrap(a, cl, b, resamples=resamples, seed=seed)
            row = {"metric": metric, "config": cfg, "comparison": f"{cfg} minus full", "n_cases": len(cases), "n_videos": two["units"],
                   "pooled_diff": -two["estimate"], "two_level_lo": -two["hi"], "two_level_hi": -two["lo"]}
            row["two_level_excludes_zero"] = bool(row["two_level_lo"] > 0 or row["two_level_hi"] < 0)
            for r in range(len(runs)):
                diffs = [y - x for x, y in zip(a[r], b[r])]  # config minus full, this run's replay of both
                ci = S.paired_bootstrap_ci(b[r], a[r], clusters=cl, resamples=resamples, seed=seed)
                flip = X.cluster_sign_flip_test(diffs, cl, resamples=resamples, seed=seed)
                row[f"run{r + 1}_diff"] = ci["diff"]
                row[f"run{r + 1}_lo"], row[f"run{r + 1}_hi"] = ci["lo"], ci["hi"]
                row[f"run{r + 1}_cluster_p"] = flip["p"]
            rows.append(row)
    return rows



def per_run_verdicts(runs: list[dict], base_records: list[dict], committed: list[dict], *, resamples: int = RESAMPLES, seed: int = SEED) -> list[dict]:
    """The Goal 4b comparison, run by run. Run r replaces the three repeated configurations in the 4b record set and leaves the other four
    (naive_rag, transcript_only, no_reranker, no_evidence_guardrail) as they were, so `full` is compared with the same six configurations and
    Holm covers the same six p-values as in 4b. Run 1 must reproduce comparisons.csv. Both rules are reported: 4b's (case-level sign-flip,
    Holm over six, interval over videos excludes 0) and the video-level rule (whole-video sign-flip)."""
    import gen9b
    others = [r for r in base_records if r["config"] not in REPEATED]
    out = []
    for i, run in enumerate(runs):
        recs = others + [r for c in REPEATED for r in run[c].values()]
        rows = gen9b.cluster_comparisons(recs, committed, resamples=resamples, seed=seed, verify=(i == 0 and resamples == RESAMPLES and _is_4b(run, base_records)))
        for r in rows:
            if r["population"] != CONTENT or r["metric"] not in METRICS or r["config"] not in REPEATED[1:]:
                continue
            word = lambda sig: ("lower" if r["diff_vs_full"] < 0 else "higher") if sig else "not different"  # noqa: E731
            out.append({"run": i + 1, "config": r["config"], "metric": r["metric"], "diff_vs_full": r["diff_vs_full"], "ci_lo": r["cluster_ci_lo"], "ci_hi": r["cluster_ci_hi"],
                        "p_holm_4b_rule": r["orig_p_holm"], "verdict_4b_rule": word(r["orig_significant"]),
                        "p_holm_video_level": r["cluster_p_holm"], "verdict_video_level": word(r["cluster_significant"])})
    return out


def _is_4b(run: dict, base_records: list[dict]) -> bool:
    """True when `run` is the 4b data itself (then the rebuild is checked against the committed comparisons.csv)."""
    return all(run[c].keys() == {r["caseId"]: r for r in base_records if r["config"] == c}.keys() for c in REPEATED)


def conclusion_rows(verdicts: list[dict], committed: list[dict], runs: int) -> list[dict]:
    """For each repeated comparison and metric: what Goal 4b concluded (from comparisons.csv) and what each run gives."""
    want = {}
    for c in committed:
        if c["population"] == CONTENT and c["metric"] in METRICS and c["config"] in REPEATED[1:]:
            want[(c["config"], c["metric"])] = (("lower" if c["direction"].startswith("lower") else "higher") if c["significant"] == "True" else "not different")
    rows = []
    for (cfg, metric), w in sorted(want.items()):
        mine = {v["run"]: v for v in verdicts if v["config"] == cfg and v["metric"] == metric}
        row = {"config": cfg, "metric": metric, "conclusion_4b": w}
        for rule in ("4b_rule", "video_level"):
            vs_ = [mine[r][f"verdict_{rule}"] for r in range(1, runs + 1)]
            for r, v in enumerate(vs_, 1):
                row[f"run{r}_{rule}"] = v
            row[f"holds_in_every_run_{rule}"] = all(v == w for v in vs_)
            row[f"runs_agreeing_{rule}"] = sum(1 for v in vs_ if v == w)
        rows.append(row)
    return rows


# ------------------------------------------------------------------ loading the repeat runs


def load_repeat_runs(base_records: list[dict]):
    """Runs 1 (Goal 4b) and 2.. (new replays) as run[config][caseId] -> score record, plus the committed description of the inputs and a status line.
    Returns None when eval/stats-9b/repeat-inputs.json does not exist yet."""
    from common9b import PRIVATE, REPO, InputMismatch, load_json, read_items, sha256_file
    import subprocess
    from pathlib import Path
    spec_file = Path(__file__).resolve().parent / "repeat-inputs.json"
    if not spec_file.exists():
        return None
    spec = load_json(spec_file)
    arc = Path(spec["archive"]["path"])
    if sha256_file(arc) != spec["archive"]["sha256"]:
        raise InputMismatch(f"repeat-run archive {arc} does not match the sha256 recorded in repeat-inputs.json")
    work = PRIVATE / "work-repeats"
    stamp = work / ".archive-sha256"
    if not (stamp.exists() and stamp.read_text() == spec["archive"]["sha256"]):
        subprocess.run(["rm", "-rf", str(work)], check=True)
        work.mkdir(parents=True, exist_ok=True, mode=0o700)
        subprocess.run(["tar", "xzf", str(arc), "-C", str(work)], check=True)
        stamp.write_text(spec["archive"]["sha256"])
    runs = [{c: {r["caseId"]: r for r in base_records if r["config"] == c} for c in REPEATED}]
    lines = []
    for entry in spec["runs"]:
        recs = read_items(work / "eval/results/stats-9b" / entry["score"])
        run = {c: {r["caseId"]: r for r in recs if r["config"] == c} for c in REPEATED}
        runs.append(run)
        gen = load_json(REPO / "eval/results/stats-9b" / entry["generation"] / "generation-summary.json")
        per = "; ".join(f"{c}: {gen['byConfig'][c]['ok']}/{gen['byConfig'][c]['planned']} answered" + (f", {gen['byConfig'][c]['failed']} failed, {gen['byConfig'][c]['timeout']} timed out" if gen["byConfig"][c]["failed"] or gen["byConfig"][c]["timeout"] else "") for c in REPEATED)
        lines.append((entry["run"], gen["status"], per, entry.get("note", "")))
    complete = all(l[1] == "complete" and "failed" not in l[2] and "timed out" not in l[2] for l in lines)
    status = (("Complete: " if complete else "**Partial or with failures**: ") + f"{len(spec['runs'])} extra replays of {', '.join(REPEATED)} on the 160 held-out cases. " +
              " ".join(f"Run {n}: {st}; {per}." + (f" {note}" if note else "") for n, st, per, note in lines))
    return runs, spec, status


def repeats_bundle(base_records: list[dict], committed: list[dict], *, resamples: int = RESAMPLES, seed: int = SEED):
    loaded = load_repeat_runs(base_records)
    if loaded is None:
        return None
    runs, spec, status = loaded
    per_config = per_config_rows(runs, resamples=resamples, seed=seed)
    diffs = difference_rows(runs, resamples=resamples, seed=seed)
    verdicts = per_run_verdicts(runs, base_records, committed, resamples=resamples, seed=seed)
    concl = conclusion_rows(verdicts, committed, len(runs))
    secondary = []
    for m in ("nugget_recall", "faithfulness", "pass"):
        secondary += per_config_rows(runs, resamples=resamples, seed=seed, metric=m)
    return {"n_runs": len(runs), "status": status, "per_config": per_config, "per_config_other_metrics": secondary, "differences": diffs, "verdicts": verdicts, "conclusions": concl, "spec": spec}
