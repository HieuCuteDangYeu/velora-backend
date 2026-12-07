#!/usr/bin/env python3
"""Check an ablation run against a saved eval/rag/diverse-live-eval.cjs run on the same questions.

    python3 eval/retrieval_ablation/compare_saved.py <run dir> --saved .benchmarks/diverse-run6-reel.json \
        --saved .benchmarks/diverse-run6-whole.json

Like for like: the saved runs have no reranker stage, so the comparison uses the run's RRF k=60 ranking before the
reranker. Differences that remain by design: the run's pool is 50 candidates per branch (saved: 200), and the index has
changed since the saved run. Rule, fixed before any data was read: a metric is OUTSIDE NOISE when the 95% cluster
bootstrap interval (over videos) of the paired difference excludes 0. Exit code 3 when any metric is outside noise.
The reranked ranking is printed too, for information only.
Writes saved_run_check.json and saved_run_check.md into the run directory.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "stats"))

import ablation as A  # noqa: E402
import velora_stats as S  # noqa: E402
from analyze import load_run  # noqa: E402

METRICS = (("rr", "rr", "MRR"), ("r1", "recall1", "Recall@1"), ("r5", "recall5", "Recall@5"))


def compare(items: list[dict], rerank: dict, saved: dict) -> list[dict]:
    scope = saved["meta"]["scope"]
    before = {c["id"]: c for c in saved["perCase"] if c.get("retrieval")}
    sub = [it for it in items if it["scope"] == scope and it["caseId"] in before]
    rows = []
    for stage, spec in (("before reranker (like for like)", {**A.CONFIGS["full"], "rerank": False}), ("with reranker (information)", A.CONFIGS["full"])):
        scored = [(it, A.evaluate_item(it, "full", spec, rerank.get(it["itemId"]))) for it in sub]
        scored = [(it, m) for it, m in scored if m is not None]
        if not scored:
            continue
        for mine, theirs, label in METRICS:
            now = [m[mine] for _, m in scored]
            old = [before[it["caseId"]]["retrieval"][theirs] for it, _ in scored]
            videos = [it["fixtureId"] for it, _ in scored]
            ci = S.paired_bootstrap_ci(now, old, clusters=videos)
            rows.append({"scope": scope, "stage": stage, "metric": label, "questions": len(scored), "videos": len(set(videos)),
                         "saved": sum(old) / len(old), "now": sum(now) / len(now), "diff": ci["diff"], "lo": ci["lo"], "hi": ci["hi"],
                         "outside_noise": bool(ci["lo"] > 0 or ci["hi"] < 0)})
    return rows


def markdown(rows: list[dict]) -> str:
    out = ["| Scope | Ranking | Metric | Questions / videos | Saved run | This run | Difference [95% CI] | Outside noise |", "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        out.append(f"| {r['scope']} | {r['stage']} | {r['metric']} | {r['questions']} / {r['videos']} | {r['saved']:.3f} | {r['now']:.3f} "
                   f"| {r['diff']:+.3f} [{r['lo']:+.3f}, {r['hi']:+.3f}] | {'YES' if r['outside_noise'] else 'no'} |")
    return "\n".join(out) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("run_dir", type=Path)
    ap.add_argument("--saved", type=Path, action="append", required=True)
    args = ap.parse_args(argv)
    items, rerank = load_run(args.run_dir)
    rows = [row for f in args.saved for row in compare(items, rerank, json.loads(f.read_text()))]
    outside = [r for r in rows if r["outside_noise"] and r["stage"].startswith("before")]
    (args.run_dir / "saved_run_check.json").write_text(json.dumps({"saved": [str(f) for f in args.saved], "rows": rows, "outside_noise": len(outside)}, indent=1))
    (args.run_dir / "saved_run_check.md").write_text(markdown(rows))
    print(markdown(rows))
    print("OUTSIDE NOISE: stop and report" if outside else "within noise on the like-for-like comparison")
    return 3 if outside else 0


if __name__ == "__main__":
    raise SystemExit(main())
