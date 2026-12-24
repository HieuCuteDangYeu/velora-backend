#!/usr/bin/env python3
"""Goal 13B step 5: eval/results/targets-v3.md, one row per PREREG target, from the saved run files only.

    targets13b.py --freshness DIR --retrieval DIR --generation DIR [--ux DIR] [--out eval/results/targets-v3.md]

Decision rule (PREREG section 1): met and confirmed = the point estimate and the relevant bound of the 95% video-level bootstrap interval both satisfy the
target; met, not confirmed = only the point estimate does; not met otherwise. A target of several parts is met only when every part is met; it is
confirmed only when every part is confirmed. A part with no run is "not tested" and the whole target is then "not tested" unless another part already fails.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402


def rows(p: Path) -> list[dict]:
    with open(p, newline="", encoding="utf8") as fh:
        return list(csv.DictReader(fh))


def verdict(point_ok: bool, bound_ok: bool) -> str:
    return "met and confirmed" if point_ok and bound_ok else "met, not confirmed" if point_ok else "not met"


def combine(parts: list[tuple[str, str]]) -> str:
    vs = [v for _, v in parts if v != "descriptive"]
    if any(v == "not met" for v in vs):
        return "not met"
    if any(v == "not tested" for v in vs):
        return "not tested"
    return "met and confirmed" if all(v == "met and confirmed" for v in vs) else "met, not confirmed"


def f(x, d=3):
    return f"{float(x):.{d}f}"


def t1(fresh: Path):
    t = rows(fresh / "t1_targets.csv")[0]
    suc = next(r for r in rows(fresh / "success_rates.csv") if r["scope"].startswith("new"))
    bnd = next(r for r in rows(fresh / "consistency_bounds.csv") if r["scope"].startswith("new run (Goal 13A)"))
    parts = [
        (f"100% playable: {suc['indexed']}/{int(suc['indexed']) + int(suc['failed'])} attempts, Wilson [{f(suc['wilson_lo'])}, {f(suc['wilson_hi'])}]", verdict(float(suc["rate"]) >= 1.0, float(suc["wilson_lo"]) >= 1.0)),
        (f"median playable, short reels ({t['n_videos']} videos) {f(t['median_playable_s'], 1)} s [{f(t['median_playable_lo'], 1)}, {f(t['median_playable_hi'], 1)}] vs <= 60 s", verdict(t["met_median_playable"] == "True", float(t["median_playable_hi"]) <= 60)),
        (f"p90 searchable, short reels {f(t['p90_searchable_s'], 1)} s [{f(t['p90_searchable_lo'], 1)}, {f(t['p90_searchable_hi'], 1)}] vs <= 300 s", verdict(t["met_p90_searchable"] == "True", float(t["p90_searchable_hi"]) <= 300)),
        (f"consistency violations {bnd['violations']}/{bnd['n_attempts']} attempts (one-sided 95% upper bound {f(bnd['upper_95_percent'], 2)}%)", verdict(int(bnd["violations"]) == 0, int(bnd["violations"]) == 0)),
    ]
    return parts, "freshness-v3 (`t1_targets.csv`, `success_rates.csv`, `consistency_bounds.csv`)"


def t2(ret: Path):
    s = json.loads((ret / "summary.json").read_text())
    p = s["headline_full"]["pooled"]
    vm, pq = p["recall5_reel_video_mean"], p["recall5_reel_per_question"]
    m = s["mde_paired_mrr_reranker_pooled_reel"]
    parts = [
        (f"Recall@5, one-reel scope, mean of per-video values over {p['videos_5plus']} videos with 5+ rows (pooled set): {f(vm[0])} [{f(vm[1])}, {f(vm[2])}] vs >= 0.85 (per question, beside it: {f(pq[0])} [{f(pq[1])}, {f(pq[2])}])", verdict(vm[0] >= 0.85, vm[1] >= 0.85)),
        (f"MDE for paired MRR with PREREG SD 0.1144 and {m['k']} videos: {f(m['prereg_sd_0.1144'], 4)} vs <= 0.05 (observed SD {f(m['sd'], 4)} gives {f(m['observed'], 4)})", verdict(m["prereg_sd_0.1144"] <= 0.05, m["prereg_sd_0.1144"] <= 0.05)),
    ]
    return parts, "retrieval-v3 (`summary.json`, `table.csv`)"


def t3(gen: Path):
    tab = rows(gen / "table.csv")
    parts = []
    for pop, label in (("primary", "primary"), ("new_only", "new only")):
        r = next(x for x in tab if x["population"] == pop and x["config"] == "full")
        dec = "descriptive" if pop == "new_only" else None
        parts.append((f"faithfulness ({label}, {r['cases']} cases) {f(r['faithfulness_answered'])} [{f(r['faithfulness_answered_lo'])}, {f(r['faithfulness_answered_hi'])}] vs >= 0.95", dec or verdict(float(r["faithfulness_answered"]) >= 0.95, float(r["faithfulness_answered_lo"]) >= 0.95)))
        parts.append((f"combined ({label}) {f(r['combined'])} [{f(r['combined_lo'])}, {f(r['combined_hi'])}] vs >= 0.80", dec or verdict(float(r["combined"]) >= 0.80, float(r["combined_lo"]) >= 0.80)))
    for pop, label, dec in (("primary", "primary set: old 68 + new", None), ("new_only", "new set, the replication", "descriptive")):
        r = next(x for x in tab if x["population"] == pop and x["config"] == "full")
        parts.append((f"unanswerable declined ({r['decline_cases']} cases, {label}) {f(r['decline_rate'])} [video bootstrap {f(r['decline_lo'])}, {f(r['decline_hi'])}; Wilson {f(r['decline_wilson_lo'])}, {f(r['decline_wilson_hi'])}] vs >= 0.95", dec or verdict(float(r["decline_rate"]) >= 0.95, float(r["decline_wilson_lo"]) >= 0.95)))  # confirmation uses Wilson, as PREREG's known-limit sentence says
    for pop, label in (("sens1", "sensitivity 1, 101 unflagged"), ("sens2", "sensitivity 2, 156")):
        r = next(x for x in tab if x["population"] == pop and x["config"] == "full")
        parts.append((f"(descriptive) {label}: combined {f(r['combined'])} [{f(r['combined_lo'])}, {f(r['combined_hi'])}], faithfulness {f(r['faithfulness_answered'])} [{f(r['faithfulness_answered_lo'])}, {f(r['faithfulness_answered_hi'])}]", "descriptive"))
    return parts, "generation-v3 (`table.csv`; three replays, Judge v2.4)"


def t4(ux: Path | None):
    if ux is None or not (ux / "latency.csv").exists():
        return [("median first answer text <= 15 s; median final <= 30 s; first citation overlaps gold >= 70%", "not tested")], "ux-v3 (not run)"
    lat = rows(ux / "latency.csv")
    rate = rows(ux / "rates.csv")
    g = "c1 answerable"
    ft = next(r for r in lat if r["group"] == g and r["measure"] == "first streamed answer text")
    fin = next(r for r in lat if r["group"] == g and r["measure"] == "final answer")
    ov = next(r for r in rate if r["measure"].startswith("first citation overlaps the gold moment, PREREG lenient rule (all timed answerable"))
    parts = [
        (f"median first answer text {f(ft['median_s'], 1)} s [{f(ft['median_lo'], 1)}, {f(ft['median_hi'], 1)}] vs <= 15 s", verdict(float(ft["median_s"]) <= 15, float(ft["median_hi"]) <= 15)),
        (f"median final answer {f(fin['median_s'], 1)} s [{f(fin['median_lo'], 1)}, {f(fin['median_hi'], 1)}] vs <= 30 s", verdict(float(fin["median_s"]) <= 30, float(fin["median_hi"]) <= 30)),
        (f"first citation overlaps the gold moment (lenient rule, all answerable, n={ov['n']}) {f(ov['rate'])} [video bootstrap {f(ov['video_boot_lo'])}, {f(ov['video_boot_hi'])}] vs >= 0.70", verdict(float(ov["rate"]) >= 0.70, float(ov["video_boot_lo"]) >= 0.70)),
    ]
    iou = next(r for r in rate if r["measure"].startswith("first citation overlaps the gold moment, IoU > 0 (without all owner-flagged"))
    parts.append((f"first citation IoU > 0 on cases whose gold timing was not flagged (n={iou['n']}) {f(iou['rate'])} [video bootstrap {f(iou['video_boot_lo'])}, {f(iou['video_boot_hi'])}] (as in the brief, descriptive beside the pre-registered rule)", "descriptive"))
    return parts, "ux-v3 (`latency.csv`, `rates.csv`)"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--freshness", type=Path, required=True)
    ap.add_argument("--retrieval", type=Path, required=True)
    ap.add_argument("--generation", type=Path, required=True)
    ap.add_argument("--ux", type=Path)
    ap.add_argument("--out", type=Path, default=C.REPO / "eval/results/targets-v3.md")
    a = ap.parse_args(argv)
    spec = [("T1 freshness", "every new video playable; short-reel median playable <= 60 s; p90 searchable <= 300 s; 0 reader-visible violations", t1(a.freshness)),
            ("T2 retrieval", "Recall@5 (one reel) >= 0.85 on held-out videos; MDE for paired MRR <= 0.05", t2(a.retrieval)),
            ("T3 answers", "faithfulness >= 0.95; combined >= 0.80; unanswerable declined >= 95%", t3(a.generation)),
            ("T4 user experience", "median first answer text <= 15 s; median final <= 30 s; first citation overlaps the gold moment in >= 70% of answerable questions", t4(a.ux))]
    lines = ["# Targets, Goal 13B (results v3)", "",
             "Targets and decision rule: `eval/dataset-v2/PREREG.md` section 1 (met and confirmed = point estimate and the relevant interval bound both satisfy the target; met, not confirmed = only the point estimate; not met otherwise; every part must hold). "
             "Intervals are 95%, video-level (bootstrap over videos, 2,000 resamples, seed 20261218). Rows marked descriptive are sensitivity analyses and decide nothing.", "",
             "| target | measured value [95% CI] | verdict | experiment |", "|---|---|---|---|"]
    detail = []
    for name, claim, (parts, src) in spec:
        decisive = [(t, v) for t, v in parts if v != "descriptive"]
        v = combine(decisive)
        lines.append(f"| **{name}**: {claim} | " + "<br>".join(t for t, _ in parts) + f" | **{v}** | {src} |")
        detail.append((name, decisive))
    lines += ["", "## Verdict per part", ""]
    for name, parts in detail:
        for t, v in parts:
            lines.append(f"- {name}: {v}: {t}")
    lines += ["", "## Notes", "",
              "- T3 decline rate: the verdict uses the Wilson lower bound (0.956 with 84 of 84 on the primary set; 0.940 with 60 of 60 on the new set), as the PREREG known-limit sentence says; the video-level bootstrap is degenerate (all 1.0).",
              "- T3 parts on the new-only set are descriptive; the verdict rows, the decline rate included (84 of 84, PREREG section 2), use the primary set (old 68 + new 174); the new-set decline rate (60 of 60) is shown beside it as the replication.",
              "- T4 was run through the public chat endpoint on 2026-12-24 (01:12 to 02:33 +07): 147 of 150 questions completed (one timeout, one connection error, one AI_UNAVAILABLE). The first streamed text arrives within 100 ms of the final message, so the two medians are the same measurement in practice. "
              "The gold overlap rate is counted on the 81 answerable questions with a timed gold moment (the others have none); 8 of 128 completed answerable questions (3 videos) were refused with \"not available in this conversation\" and count as misses. Declines were classified once more from the answers kept outside git because the client's first pattern missed the standard decline wording (applied to every answer; see the run manifest).",
              "- T4 refusals \"not available in this conversation\" (8 answerable questions, 3 videos): the sufficiency step refuses when a quoted title with an episode or part number is not the stored title; the benchmark reels were stored as `[paper-test] ...` while the questions quote the real title (test-setup artefact; retrieval had found the evidence). Without the 5 affected timed questions the overlap rate is 37 of 76 = 0.487, still below 0.70.",
              "- Two figures differ in the last digit between documents by construction: the short-reel playable upper bound is 44.5 s here (PREREG bootstrap: 2,000 resamples, seed 20261218) and 44.1 s in T16A (RQ1 method: 10,000 resamples, seed 20261207), same point estimate 34.4 s; the per-question one-reel Recall@5 is 296/346 = 0.8555 rounded from 0.85549, printed 0.855 here and 0.856 in T15D/FINDINGS because the build rounds the 4-decimal CSV value a second time (see FINDINGS-v3).",
              "- T4 latency is a single-region measurement of one host pair (homelab ai-service, Cloudflare Llama 3.3 70B, a laptop hosting the local models); host load is in the run (`load.jsonl`, `summary.json`)."]
    a.out.write_text("\n".join(lines) + "\n")
    print(f"wrote {a.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
