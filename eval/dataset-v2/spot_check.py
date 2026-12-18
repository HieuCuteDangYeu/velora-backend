#!/usr/bin/env python3
"""Turns the labels of the dataset spot check into an error rate with a Wilson interval (Goal 13A step 6).

    python3 -B eval/dataset-v2/spot_check.py <spot-check-labels.json> [--key .benchmarks/dataset-v2/spot-check/key.json] [--json out.json]

The exported labels mark each item correct, fixable or wrong. Two rates are printed per kind (retrieval, answer, unanswerable) and overall:
  error rate (strict)   = wrong / marked                      -- the item is unusable as written
  error rate (any)      = (wrong + fixable) / marked          -- the item needs a change
Both come with a 95% Wilson interval (eval/stats/velora_stats.py wilson_interval). The file holds held-out text only in notes, so the
output prints counts and rates, never the notes. Unmarked items are listed by count and left out of the rates.
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stats"))
from velora_stats import wilson_interval  # noqa: E402

VERDICTS = ("correct", "fixable", "wrong")


def kind_of(item: dict) -> str:
    """The page writes the kind into each exported item; older exports fall back on the id prefix."""
    return item.get("kind") or ("retrieval" if item["itemId"].startswith("ret:") else "answer")


def rates(verdicts: list[str]) -> dict:
    n = len(verdicts)
    wrong = sum(v == "wrong" for v in verdicts)
    fixable = sum(v == "fixable" for v in verdicts)
    out = {"marked": n, "correct": n - wrong - fixable, "fixable": fixable, "wrong": wrong}
    for name, k in (("strict", wrong), ("any", wrong + fixable)):
        if n:
            w = wilson_interval(k, n)
            out[name] = {"errors": k, "rate": w["p"], "low": w["lo"], "high": w["hi"]}
        else:
            out[name] = {"errors": 0, "rate": None, "low": None, "high": None}
    return out


def analyse(labels: dict, key: dict | None = None) -> dict:
    if labels.get("format") != "velora-spot-check-v1":
        raise ValueError("not a velora-spot-check-v1 export")
    if key and labels.get("packetSha256") != key.get("packetSha256"):
        raise ValueError("the labels come from a different packet than the key")
    by_kind: dict[str, list[str]] = {}
    unmarked = 0
    for item in labels["items"]:
        verdict = item.get("verdict")
        if verdict is None:
            unmarked += 1
            continue
        if verdict not in VERDICTS:
            raise ValueError(f"bad verdict {verdict!r} for {item['itemId']}")
        by_kind.setdefault(kind_of(item), []).append(verdict)
    every = [v for vs in by_kind.values() for v in vs]
    return {"unmarked": unmarked, "overall": rates(every), "byKind": {k: rates(v) for k, v in sorted(by_kind.items())}}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("labels")
    ap.add_argument("--key")
    ap.add_argument("--json")
    args = ap.parse_args(argv)
    labels = json.loads(Path(args.labels).read_text())
    key = json.loads(Path(args.key).read_text()) if args.key else None
    result = analyse(labels, key)
    for name, r in [("overall", result["overall"]), *result["byKind"].items()]:
        s, a = r["strict"], r["any"]
        fmt = lambda x: "n/a" if x["rate"] is None else f"{x['rate']:.3f} [{x['low']:.3f}, {x['high']:.3f}]"
        print(f"{name:13s} marked {r['marked']:3d}  correct {r['correct']:3d}  fixable {r['fixable']:3d}  wrong {r['wrong']:3d}   strict error {fmt(s)}   any error {fmt(a)}")
    if result["unmarked"]:
        print(f"{result['unmarked']} items are unmarked and not counted")
    if args.json:
        Path(args.json).write_text(json.dumps(result, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
