#!/usr/bin/env python3
"""Goal 12 step 0: which model drafted the answers in the 4b replay? Per-case evidence from saved items; writes aggregates only.

    step0.py <out csv> --b4 <dir holding the 4b items (extracted from the private archive)> --arm NAME=<generation dir> ...

For the cases that have a draft step (draftAnswerNode above 100 ms) in 4b and in every new arm: the median draft time and answer length per arm, and the
correlation of each case's answer length in 4b with the same case's answer length in each new arm. No text is written.
"""
from __future__ import annotations

import argparse
import csv
import glob
import json
import math
import statistics as st
from pathlib import Path


def load(pattern: str) -> dict:
    out = {}
    for f in glob.glob(pattern, recursive=True):
        r = json.load(open(f))["result"]
        if r.get("config") == "full":
            out[r["caseId"]] = ((r.get("trace") or {}).get("nodeTimings", {}).get("draftAnswerNode") or 0, len(r.get("answer") or ""))
    return out


def corr(x, y):
    mx, my = st.mean(x), st.mean(y)
    return sum((a - mx) * (b - my) for a, b in zip(x, y)) / math.sqrt(sum((a - mx) ** 2 for a in x) * sum((b - my) ** 2 for b in y))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--b4", required=True)
    ap.add_argument("--arm", action="append", required=True)
    a = ap.parse_args()
    arms = {"4b_replay": load(str(Path(a.b4) / "**" / "items" / "*.json"))}
    for spec in a.arm:
        n, d = spec.split("=", 1)
        arms[n] = load(str(Path(d) / "items" / "*.json"))
    common = [c for c in arms["4b_replay"] if all(c in v for v in arms.values()) and all(v[c][0] > 100 for v in arms.values())]
    rows = []
    for n, v in arms.items():
        t = sorted(v[c][0] for c in common)
        ln = [v[c][1] for c in common]
        rows.append({"arm": n, "matched_cases": len(common), "draft_ms_p50": t[len(t) // 2], "draft_ms_mean": round(st.mean(t)), "answer_chars_p50": sorted(ln)[len(ln) // 2],
                     "answer_length_corr_with_4b": round(corr([arms["4b_replay"][c][1] for c in common], ln), 3)})
    with open(a.out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    for r in rows:
        print(r)


if __name__ == "__main__":
    main()
