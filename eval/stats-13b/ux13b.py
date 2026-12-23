#!/usr/bin/env python3
"""Goal 13B step 4: analysis of the user-experience run (PREREG T4), from the saved result files only.

    python3 -B eval/stats-13b/ux13b.py analyze RUNDIR [--check]

RUNDIR holds `results.jsonl` (one line per question: timings in ms since the send, citations as reel and seconds, flags; no question or answer
text), `plan_meta.json` (case id, phase, answerable, boundary-flag, any-flag, gold range, video id), `load.jsonl` (host load samples) and optionally
`stages.json` (stage durations per question from Langfuse). Medians and p90 carry video-level percentile bootstrap intervals (2,000 resamples,
seed 20261218, PREREG); rates carry a Wilson interval on questions and a video bootstrap beside it.
"""
from __future__ import annotations

import argparse
import csv
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402

import velora_stats as S  # noqa: E402

BOOT, SEED = 2_000, 20261218
STAGE_ORDER = ["guardrails", "router", "retrieval", "sufficiency", "draft", "verifier", "citations"]


def q(xs, p):
    return S._quantile(sorted(xs), p)


def boot_stat(rows, key, stat):
    vals = [(r["video"], r[key]) for r in rows if r.get(key) is not None]
    if not vals:
        return None
    r = S.cluster_bootstrap_stat([v for _, v in vals], [c for c, _ in vals], stat, resamples=BOOT, seed=SEED)
    return {"n": len(vals), "videos": r["units"], "estimate": r["estimate"], "lo": r["lo"], "hi": r["hi"]}


def boot_rate(rows, pred):
    if not rows:
        return None
    k = sum(1 for r in rows if pred(r))
    w = S.wilson_interval(k, len(rows))
    b = S.cluster_bootstrap_stat([1.0 if pred(r) else 0.0 for r in rows], [r["video"] for r in rows], lambda v: sum(v) / len(v), resamples=BOOT, seed=SEED)
    return {"n": len(rows), "k": k, "rate": k / len(rows), "wilson_lo": w["lo"], "wilson_hi": w["hi"], "video_boot_lo": b["lo"], "video_boot_hi": b["hi"], "videos": b["units"]}


def load_rows(run: Path) -> list[dict]:
    meta = {m["caseId"]: m for m in json.loads((run / "plan_meta.json").read_text())}
    rows = []
    for line in (run / "results.jsonl").read_text().splitlines():
        if line.strip():
            r = json.loads(line)
            m = meta[r["caseId"]]
            rows.append({**r, "video": m["video"], "boundaryFlagged": m["boundaryFlagged"], "anyFlagged": m["anyFlagged"],
                         "goldStartSec": m.get("goldStartSec"), "goldEndSec": m.get("goldEndSec")})
    return rows


def latency_rows(rows: list[dict]) -> list[dict]:
    out = []
    groups = {"c1 all questions": [r for r in rows if r["phase"] == "c1"], "c1 answerable": [r for r in rows if r["phase"] == "c1" and r["answerable"]],
              "c1 unanswerable": [r for r in rows if r["phase"] == "c1" and not r["answerable"]], "c2 answerable (concurrency 2)": [r for r in rows if r["phase"] == "c2"]}
    for name, g in groups.items():
        done = [r for r in g if r.get("outcome") == "final"]
        for key, label in (("ackMs", "send acknowledged"), ("firstTokenMs", "first streamed answer text"), ("finalMs", "final answer"), ("firstCitationMs", "first citation")):
            ms = [dict(r, **{key: None if r.get(key) is None else r[key] / 1000}) for r in done]
            med = boot_stat(ms, key, lambda v: q(v, 0.5))
            p90 = boot_stat(ms, key, lambda v: q(v, 0.9))
            if med:
                out.append({"group": name, "measure": label, "questions": len(g), "completed": len(done), "n": med["n"], "videos": med["videos"], "median_s": med["estimate"], "median_lo": med["lo"],
                            "median_hi": med["hi"], "p90_s": p90["estimate"], "p90_lo": p90["lo"], "p90_hi": p90["hi"]})
    return out


def rate_rows(rows: list[dict]) -> list[dict]:
    out = []
    c1 = [r for r in rows if r["phase"] == "c1"]
    for name, g in (("c1 all", c1), ("c2", [r for r in rows if r["phase"] == "c2"])):
        out.append({"measure": f"answer completed ({name})", **(boot_rate(g, lambda r: r.get("outcome") == "final") or {})})
    un = [r for r in c1 if not r["answerable"] and r.get("outcome") == "final"]
    out.append({"measure": "unanswerable questions declined (abstained: no citation and refusal wording)", **(boot_rate(un, lambda r: r.get("abstained")) or {})})
    an = [r for r in rows if r["answerable"] and r.get("outcome") == "final"]
    out.append({"measure": "answerable questions declined (should be 0)", **(boot_rate(an, lambda r: r.get("abstained")) or {})})
    out.append({"measure": "answerable questions with at least one citation", **(boot_rate(an, lambda r: (r.get("citationCount") or 0) > 0) or {})})
    timed = [r for r in an if r.get("goldStartSec") is not None]  # only cases with a gold moment can have a citation overlap
    denominators = (("all timed answerable (as pre-registered)", timed), ("without the range-boundary-flagged cases", [r for r in timed if not r["boundaryFlagged"]]),
                    ("without all owner-flagged cases", [r for r in timed if not r["anyFlagged"]]))
    for label, g in denominators:
        out.append({"measure": f"first citation overlaps the gold moment, PREREG lenient rule ({label})", **(boot_rate(g, lambda r: bool(r.get("firstCitationLenientHit"))) or {})})
        out.append({"measure": f"first citation overlaps the gold moment, IoU > 0 ({label})", **(boot_rate(g, lambda r: (r.get("firstCitationIou") or 0) > 0) or {})})
    cc = [r.get("citationCount") for r in an if r.get("citationCount") is not None]
    out.append({"measure": "citations per answerable answer, median (descriptive)", "n": len(cc), "rate": statistics.median(cc) if cc else None})
    return out


def load_summary(run: Path) -> dict:
    f = run / "load.jsonl"
    if not f.exists():
        return {}
    xs = [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
    pick = lambda k: [x[k] for x in xs if x.get(k) is not None]
    return {"samples": len(xs), "homelab_load1_median": statistics.median(pick("homelabLoad1")) if pick("homelabLoad1") else None, "homelab_load1_max": max(pick("homelabLoad1")) if pick("homelabLoad1") else None,
            "laptop_load1_median": statistics.median(pick("laptopLoad1")) if pick("laptopLoad1") else None, "laptop_load1_max": max(pick("laptopLoad1")) if pick("laptopLoad1") else None,
            "laptop_cpus": xs[0].get("laptopCpus") if xs else None, "first_sample": xs[0]["at"] if xs else None, "last_sample": xs[-1]["at"] if xs else None}


def stage_rows(run: Path, rows: list[dict]) -> list[dict]:
    f = run / "stages.json"
    if not f.exists():
        return []
    st = json.loads(f.read_text())
    out = []
    vids = {r["caseId"]: r["video"] for r in rows}
    for name in STAGE_ORDER:
        pts = [{"video": vids[c], "v": v[name]} for c, v in st.items() if c in vids and v.get(name) is not None]
        if not pts:
            out.append({"stage": name, "n": 0})
            continue
        med = boot_stat(pts, "v", lambda x: q(x, 0.5))
        p90 = boot_stat(pts, "v", lambda x: q(x, 0.9))
        out.append({"stage": name, "n": med["n"], "videos": med["videos"], "median_s": med["estimate"], "median_lo": med["lo"], "median_hi": med["hi"], "p90_s": p90["estimate"], "p90_lo": p90["lo"], "p90_hi": p90["hi"]})
    return out


def write_csv(path: Path, rows: list[dict]) -> None:
    fields = list(dict.fromkeys(k for r in rows for k in r)) if rows else []
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)


def cmd_analyze(run: Path, check: bool) -> None:
    rows = load_rows(run)
    out = run / "_check" if check else run
    out.mkdir(exist_ok=True)
    lat, rates, stages = latency_rows(rows), rate_rows(rows), stage_rows(run, rows)
    write_csv(out / "latency.csv", lat)
    write_csv(out / "rates.csv", rates)
    write_csv(out / "stages.csv", stages)
    per = [{k: r.get(k) for k in ("caseId", "phase", "answerable", "answerType", "video", "outcome", "ackMs", "firstTokenMs", "finalMs", "firstCitationMs", "citationCount", "abstained", "refusalWording", "streamedTokens",
                                  "answerChars", "firstCitationSameReel", "firstCitationOverlapSec", "firstCitationIou", "firstCitationLenientHit", "boundaryFlagged", "anyFlagged", "failure", "error")} for r in rows]
    write_csv(out / "per_question.csv", per)
    summary = {"questions": len(rows), "by_phase": {p: sum(1 for r in rows if r["phase"] == p) for p in ("c1", "c2")}, "outcomes": {o: sum(1 for r in rows if r.get("outcome") == o) for o in {r.get("outcome") for r in rows}},
               "load": load_summary(run), "bootstrap": {"resamples": BOOT, "seed": SEED}}
    (out / "summary.json").write_text(json.dumps(summary, indent=1, sort_keys=True))
    if check:
        bad = [f.name for f in sorted(out.glob("*")) if not (run / f.name).exists() or (run / f.name).read_bytes() != f.read_bytes()]
        for f in out.glob("*"):
            f.unlink()
        out.rmdir()
        if bad:
            raise SystemExit(f"outputs differ from the committed files: {bad}")
        print("ux analysis reproduces the committed outputs")
    else:
        print(json.dumps({"latency": lat[:4], "rates": rates[:6]}, indent=1, default=str)[:1800])


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["analyze"])
    ap.add_argument("run", type=Path)
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    cmd_analyze(a.run, a.check)
    return 0


if __name__ == "__main__":
    sys.exit(main())
