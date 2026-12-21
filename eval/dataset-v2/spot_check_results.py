#!/usr/bin/env python3
"""Writes the aggregate results of the Goal 13A dataset checks into eval/results/dataset-v2/<run>/ (counts, rates and Wilson intervals only; no held-out text).

    python3 -B eval/dataset-v2/spot_check_results.py --labels <spot-check-labels.json> --run 20261221T2100Z-spot-check

Reads the owner's labels of the 60 retrieval rows, the private retrieval rows (types, tiers, videos) and the review record of the answer cases. Writes:
  spot_check_retrieval.csv     strict (wrong) and any (fixable + wrong) error with Wilson 95% intervals
  spot_check_strata.csv        the same by question type and by reference tier, with the ticked reasons
  spot_check_answer_cases.csv  the answer-case error from the owner's full nugget review (flagged / reviewed)
  t2_sensitivity_design.csv    rows, videos and MDE for T2 with all question types and without the type where the failures cluster
  manifest.json                what was read (hashes), the rule used for the T2 sensitivity analysis
"""
import argparse
import collections
import csv
import hashlib
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "eval" / "stats"))
from velora_stats import wilson_interval  # noqa: E402
from velora_stats_ext import mde_clusters  # noqa: E402

REASONS = ["vague", "asr", "shifted", "short", "long", "absent", "other"]
SD_BETWEEN_VIDEOS = 0.1144   # PREREG T2
MDE_TARGET, MIN_VIDEOS = 0.05, 44


def rate_row(k: int, n: int) -> dict:
    w = wilson_interval(k, n)
    return {"errors": k, "marked": n, "rate": round(w["p"], 6), "wilson_lo": round(w["lo"], 6), "wilson_hi": round(w["hi"], 6)}


def strata(items: list, rows: dict, dim: str, key) -> list:
    out = []
    for value in sorted({key(rows[i["itemId"]]) for i in items}):
        sub = [i for i in items if key(rows[i["itemId"]]) == value]
        c = collections.Counter(i["verdict"] for i in sub)
        reasons = collections.Counter(r for i in sub for r in i.get("reasons", []))
        out.append({"dimension": dim, "value": value, "marked": len(sub), "correct": c["correct"], "fixable": c["fixable"], "wrong": c["wrong"],
                    **{f"reason_{r}": reasons[r] for r in REASONS}})
    return out


def design(rows_all: list, excl: str | None, label: str, population: str) -> dict:
    ans = [r for r in rows_all if r["status"] == "REVIEWED" and r["review"]["verdict"] == "answered" and r["type"] != excl]
    per = collections.Counter(r["fixtureId"] for r in ans)
    k = sum(1 for v in per.values() if v >= 5)
    mde = mde_clusters(SD_BETWEEN_VIDEOS, k) if k >= 3 else None
    claim = "MDE claim allowed" if k >= MIN_VIDEOS else "descriptive only (fewer than 44 videos with 5 or more answered rows; no MDE claim)"
    return {"analysis": label, "population": population, "answered_rows": len(ans), "videos_with_rows": len(per), "videos_with_5_or_more_rows": k,
            "mde_paired_mrr": "" if mde is None else round(mde, 4), "status": claim}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", required=True)
    ap.add_argument("--run", required=True)
    ap.add_argument("--cluster-type", default="detail")
    args = ap.parse_args()
    out = REPO / "eval" / "results" / "dataset-v2" / args.run
    out.mkdir(parents=True, exist_ok=True)
    labels_path = Path(args.labels)
    labels = json.loads(labels_path.read_text())
    key = json.loads((REPO / ".benchmarks/dataset-v2/spot-check/retrieval-key.json").read_text())
    if labels["packetSha256"] != key["packetSha256"]:
        raise SystemExit("labels come from a different packet")
    new_path = REPO / ".benchmarks/dataset-v2/rag-diverse-v3.jsonl"
    new = [json.loads(line) for line in new_path.read_text().splitlines() if line]
    old_path = REPO / "eval/rag/datasets/rag-diverse-v1.jsonl"
    old = [r for r in map(json.loads, old_path.read_text().splitlines()) if r["split"] == "heldout"]
    rows = {"ret:" + r["id"]: r for r in new}
    items = labels["items"]
    if any(i["verdict"] is None for i in items) or len(items) != 60:
        raise SystemExit("every one of the 60 retrieval rows must be marked")
    c = collections.Counter(i["verdict"] for i in items)
    with open(out / "spot_check_retrieval.csv", "w", newline="") as f:
        w = csv.DictWriter(f, ["scope", "correct", "fixable", "wrong", "errors", "marked", "rate", "wilson_lo", "wilson_hi"]); w.writeheader()
        for scope, k in (("strict (wrong)", c["wrong"]), ("any (fixable + wrong)", c["wrong"] + c["fixable"])):
            w.writerow({"scope": scope, "correct": c["correct"], "fixable": c["fixable"], "wrong": c["wrong"], **rate_row(k, len(items))})
    srows = strata(items, rows, "question type", lambda r: r["type"]) + strata(items, rows, "reference tier", lambda r: r["referenceTier"])
    with open(out / "spot_check_strata.csv", "w", newline="") as f:
        w = csv.DictWriter(f, list(srows[0])); w.writeheader(); w.writerows(srows)
    review = json.loads((REPO / "eval/nuggets/heldout-v3.reviewed.sha256.json").read_text())
    ac = rate_row(review["reviewExport"]["flaggedCases"], review["counts"]["nuggetCases"])
    with open(out / "spot_check_answer_cases.csv", "w", newline="") as f:
        w = csv.DictWriter(f, ["scope", "flagged", "reviewed", "rate", "wilson_lo", "wilson_hi"]); w.writeheader()
        w.writerow({"scope": "answer cases, owner's full nugget review", "flagged": ac["errors"], "reviewed": ac["marked"], "rate": ac["rate"], "wilson_lo": ac["wilson_lo"], "wilson_hi": ac["wilson_hi"]})
    t = args.cluster_type
    drows = [design(new + old, None, "T2 primary: all question types", "old held-out + new videos"),
             design(new + old, t, f"T2 sensitivity: without type {t}", "old held-out + new videos"),
             design(new, None, "T2 replication: all question types", "new videos only"),
             design(new, t, f"T2 replication sensitivity: without type {t}", "new videos only")]
    with open(out / "t2_sensitivity_design.csv", "w", newline="") as f:
        w = csv.DictWriter(f, list(drows[0])); w.writeheader(); w.writerows(drows)
    sha = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
    manifest = {
        "note": "Goal 13A: owner's spot check of 60 retrieval rows, the answer-case error from the nugget review, and the design counts of the pre-specified T2 sensitivity analysis. Aggregates only; no held-out text.",
        "run": args.run, "labelsFile": labels_path.name, "labelsSha256": sha(labels_path), "packetSha256": key["packetSha256"],
        "retrievalRowsSha256": sha(new_path), "oldHeldoutRowsSource": "eval/rag/datasets/rag-diverse-v1.jsonl (split heldout)",
        "reviewRecord": "eval/nuggets/heldout-v3.reviewed.sha256.json", "reviewRecordSha256": sha(REPO / "eval/nuggets/heldout-v3.reviewed.sha256.json"),
        "decision": "retrieval gold kept as it is (owner, 2026-12-21): no row dropped or edited",
        "t2SensitivityRule": f"the same T2 analysis without the whole question type where the failures cluster ({t}: {sum(1 for i in items if rows[i['itemId']]['type'] == t and i['verdict'] != 'correct')} of {c['fixable'] + c['wrong']} problem rows); descriptive only (no MDE claim) when fewer than {MIN_VIDEOS} videos keep 5 or more answered rows",
        "script": "eval/dataset-v2/spot_check_results.py",
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps({"run": str(out.relative_to(REPO)), "retrieval": {"correct": c["correct"], "fixable": c["fixable"], "wrong": c["wrong"]}, "design": drows}, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
