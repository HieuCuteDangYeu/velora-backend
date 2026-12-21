#!/usr/bin/env python3
"""Goal 12 step 1: audit of the development model comparisons.

    python3 -B eval/models/audit.py extract <run dir> [--bench .benchmarks]   # scores only, needs the saved runs
    python3 -B eval/models/audit.py analyze <run dir>                          # everything else, from the run folder
    python3 -B eval/models/audit.py analyze <run dir> --check                  # fail if the csv files differ
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_lib import CORRECT, HALF, extract_file, holm, load_rows, paired  # noqa: E402

# stem of the saved run -> role in the comparisons
SOURCES = [
    "diverse-e2e-5-bare-fixed", "diverse-e2e-10-muse", "diverse-e2e-17-full", "diverse-e2e-21-budget90", "diverse-e2e-22-final",
    "diverse-e2e-26-cfscout", "diverse-e2e-28-cfanswer", "diverse-e2e-29-cfwide", "diverse-e2e-32-retryfix",
    "diverse-e2e-33-jsonschema", "diverse-e2e-34-jsonschema-b", "diverse-e2e-77-reason-ranges", "diverse-e2e-78-repeat-chapters",
    "diverse-e2e-79-repeat-ranges", "diverse-e2e-80-llama-3.3-70b-chapters", "diverse-e2e-81-llama-3.3-70b-ranges",
    "diverse-e2e-82-gpt-oss-120b-chapters", "diverse-e2e-83-gpt-oss-120b-ranges",
]

M = "diverse-e2e-"
# Each contrast: comparison letter, id, a (treatment), b (reference), the rows it covers and the family it is corrected in.
CONTRASTS = [
    # a) Muse vs local e2b, 32 rows
    dict(cmp="a", id="a1", a=M + "10-muse", b=M + "5-bare-fixed", label="Muse vs the local run the document used (11-22 build)"),
    dict(cmp="a", id="a2", a=M + "10-muse", b=M + "17-full", label="Muse vs the local run made next day (11-24 12:12)"),
    dict(cmp="a", id="a3", a=M + "10-muse", b=M + "22-final", label="Muse vs the local final run (11-24 15:48)"),
    # b) Scout vs local e2b
    dict(cmp="b", id="b1", a=M + "26-cfscout", b=M + "22-final", label="Scout ANSWER+SUFFICIENCY vs local, 32 rows"),
    dict(cmp="b", id="b2", a=M + "28-cfanswer", b=M + "22-final", label="Scout ANSWER only vs local, 31 rows"),
    dict(cmp="b", id="b2x", a=M + "28-cfanswer", b=M + "26-cfscout", label="Scout ANSWER only vs Scout ANSWER+SUFFICIENCY"),
    dict(cmp="b", id="b3", a=M + "29-cfwide", b=M + "22-final", label="Scout ANSWER only vs local, wide check (134 rows)"),
    # d) json_schema noise
    dict(cmp="d", id="d1", a=M + "33-jsonschema", b=M + "34-jsonschema-b", label="json_schema run A vs run B (same configuration)"),
    dict(cmp="d", id="d2", a=M + "33-jsonschema", b=M + "32-retryfix", label="json_schema run A vs retry fix only"),
    dict(cmp="d", id="d3", a=M + "34-jsonschema-b", b=M + "32-retryfix", label="json_schema run B vs retry fix only"),
    # e) long-range model A/B
    dict(cmp="e", id="e1c", a=M + "80-llama-3.3-70b-chapters", b=M + "78-repeat-chapters", label="chapters: Llama 3.3 70B vs Scout"),
    dict(cmp="e", id="e2c", a=M + "82-gpt-oss-120b-chapters", b=M + "78-repeat-chapters", label="chapters: gpt-oss-120b vs Scout"),
    dict(cmp="e", id="e3c", a=M + "82-gpt-oss-120b-chapters", b=M + "80-llama-3.3-70b-chapters", label="chapters: gpt-oss-120b vs Llama 3.3 70B"),
    dict(cmp="e", id="e1r", a=M + "81-llama-3.3-70b-ranges", b=M + "79-repeat-ranges", label="ranges: Llama 3.3 70B vs Scout (the 32 rows both saw)"),
    dict(cmp="e", id="e2r", a=M + "83-gpt-oss-120b-ranges", b=M + "79-repeat-ranges", label="ranges: gpt-oss-120b vs Scout (the 32 rows both saw)"),
    dict(cmp="e", id="e3r", a=M + "83-gpt-oss-120b-ranges", b=M + "81-llama-3.3-70b-ranges", label="ranges: gpt-oss-120b vs Llama 3.3 70B (48 rows)"),
]
SUBSETS = [("all", lambda r: True), ("detail", lambda r: r["type"] == "detail"), ("chapter", lambda r: r["type"] == "chapter"),
           ("timestamp", lambda r: r["type"] == "timestamp"), ("opening", lambda r: r["type"] == "opening")]
METRICS = [("factual", "factual", None), ("correct", "factual", CORRECT), ("half", "factual", HALF), ("summary_correct", "summary", CORRECT)]


def cmd_extract(run: Path, bench: Path) -> None:
    (run / "rows").mkdir(parents=True, exist_ok=True)
    info = {s: extract_file(bench / f"{s}.json", run / "rows") for s in SOURCES}
    (run / "sources.json").write_text(json.dumps(info, indent=1, sort_keys=True) + "\n")
    print(f"extracted {len(info)} runs (scores only) into {run / 'rows'}")


def compute(run: Path) -> dict:
    arms = {s: load_rows(run, s) for s in SOURCES}
    out_rows = []
    for c in CONTRASTS:
        for sub, sel in SUBSETS:
            for name, field, thr in METRICS:
                r = paired(arms[c["a"]], arms[c["b"]], metric=field, select=sel, threshold=thr)
                if r is None or r["n"] < 3:
                    continue
                out_rows.append({"cmp": c["cmp"], "contrast": c["id"], "label": c["label"], "subset": sub, "metric": name, **r})
    # Holm within each comparison. a, b, d: each contrast is its own comparison and its family is the strata (all, detail,
    # chapter, timestamp, opening) per metric. e: the three pairwise model contrasts are the family (chapters and ranges
    # separately), on all rows.
    for name, _, _ in METRICS:
        for cid in sorted({c["id"] for c in CONTRASTS if c["cmp"] != "e"}):
            holm([r for r in out_rows if r["contrast"] == cid and r["metric"] == name])
        for kind in ("c", "r"):
            holm([r for r in out_rows if r["cmp"] == "e" and r["contrast"].endswith(kind) and r["subset"] == "all" and r["metric"] == name])
    return {"contrasts": out_rows, "arms": arms}


# Comparison c has aggregates only (the jest spec prints counts, no per-row file). What the counts do fix: with off-topic rows N,
# arm A catching a and arm B catching b (a > b), the number of rows only B caught, c, can be 0..min(N - a, b) and A-only is then
# a - b + c. The exact two-sided McNemar p is computed for every feasible c and the extremes are reported as a bound.
ROUTER = [  # (label, N off-topic rows, A caught, B caught, A, B)
    ("router json_schema: local e2b vs Scout", 79, 76, 64, "local gemma4 e2b", "Llama 4 Scout"),
    ("router prompt-only: local e2b vs Scout", 79, 76, 49, "local gemma4 e2b", "Llama 4 Scout"),
]


def mcnemar_exact(a_only: int, b_only: int) -> float:
    n, k = a_only + b_only, min(a_only, b_only)
    if n == 0:
        return 1.0
    return min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n)


def router_bounds() -> list[dict]:
    rows = []
    for label, n, ca, cb, a, b in ROUTER:
        ps = {c: mcnemar_exact(ca - cb + c, c) for c in range(0, min(n - ca, cb) + 1)}
        rows.append({"comparison": label, "off_topic_rows": n, "caught_a": ca, "caught_b": cb, "arm_a": a, "arm_b": b,
                     "p_min": min(ps.values()), "p_max": max(ps.values()), "feasible_b_only_range": f"0-{min(n - ca, cb)}"})
    return rows


ROUTER_FIELDS = ["comparison", "off_topic_rows", "caught_a", "caught_b", "arm_a", "arm_b", "feasible_b_only_range", "p_min", "p_max"]

FIELDS = ["cmp", "contrast", "label", "subset", "metric", "n", "videos", "mean_a", "mean_b", "diff", "lo", "hi", "p_flip", "p_exact", "p_holm", "a_only", "b_only", "p_mcnemar"]


def fmt(v):
    return "" if v is None else (f"{v:.6f}" if isinstance(v, float) else str(v))


def write_csv(path: Path, rows: list[dict], fields: list[str]) -> None:
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: fmt(r.get(k)) for k in fields})


def cmd_analyze(run: Path, check: bool) -> None:
    res = compute(run)
    outputs = {"audit_contrasts.csv": (res["contrasts"], FIELDS)}
    # per-arm descriptive table: rows, judged, unanswered, splits, judge model
    desc = []
    for s, rows in res["arms"].items():
        vals = [r for r in rows.values() if r["factual"] is not None]
        desc.append({"run": s, "rows": len(rows), "judged": len(vals), "unjudged": len(rows) - len(vals),
                     "dev": sum(1 for r in rows.values() if r["split"] == "dev"), "heldout": sum(1 for r in rows.values() if r["split"] == "heldout"),
                     "videos": len({r["video"] for r in rows.values()}), "mean_factual": sum(r["factual"] for r in vals) / len(vals),
                     "correct": sum(1 for r in vals if r["factual"] >= CORRECT - 1e-9), "half": sum(1 for r in vals if r["factual"] >= HALF - 1e-9),
                     "refused": sum(r["refused"] for r in rows.values()), "judge": ";".join(sorted({r["judge_model"] or "none" for r in rows.values()}))})
    outputs["audit_router.csv"] = (router_bounds(), ROUTER_FIELDS)
    outputs["audit_arms.csv"] = (desc, ["run", "rows", "judged", "unjudged", "dev", "heldout", "videos", "mean_factual", "correct", "half", "refused", "judge"])
    if check:
        bad = []
        for name, (rows, fields) in outputs.items():
            tmp = run / f".{name}.check"
            write_csv(tmp, rows, fields)
            if tmp.read_text() != (run / name).read_text():
                bad.append(name)
            tmp.unlink()
        if bad:
            sys.exit(f"analysis differs from the committed files: {bad}")
        print("audit analysis reproduces the committed csv files")
        return
    for name, (rows, fields) in outputs.items():
        write_csv(run / name, rows, fields)
    print(f"wrote {', '.join(outputs)} ({len(res['contrasts'])} contrast rows)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["extract", "analyze"])
    ap.add_argument("run", type=Path)
    ap.add_argument("--bench", type=Path, default=Path(".benchmarks"))
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    cmd_extract(a.run, a.bench) if a.cmd == "extract" else cmd_analyze(a.run, a.check)
