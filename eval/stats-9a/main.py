#!/usr/bin/env python3
"""Goal 9A: stronger statistics for retrieval and streaming, from committed data only.

    eval/stats-9a/run                         write eval/results/stats-9a/<utc timestamp>/ (CSVs, STATS-9A.md, manifest.json)
    eval/stats-9a/run --check <run dir>       regenerate into a temporary folder and fail if any output differs from <run dir>
    eval/stats-9a/run --no-freeze             skip `node eval/freeze.cjs --check` (tests only)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO / "eval" / "paper"))

import report9a  # noqa: E402
import retrieval9a as R  # noqa: E402
import streaming9a as T  # noqa: E402
import registry  # noqa: E402
import velora_stats as S  # noqa: E402

RETRIEVAL_RUN = REPO / "eval" / "results" / "retrieval" / "20261209T091937Z"
RESAMPLES = 10_000
SEED = S.DEFAULT_SEED
OUTPUT_FILES = ["cluster_comparisons.csv", "significance_changes.csv", "icc.csv", "per_video_differences.csv", "per_video_consistency.csv", "power.csv",
                "freshness_wilcoxon.csv", "freshness_mcnemar.csv", "cost_model.csv", "cost_residuals.csv", "attempts_monitored.csv", "fault_trials.csv",
                "zero_event_bounds.csv", "zero_event_claims.csv", "summary.json", "STATS-9A.md"]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def tree(path: Path, pattern: str = "*") -> dict:
    files = sorted(p for p in path.glob(pattern) if p.is_file())
    h = hashlib.sha256()
    for p in files:
        h.update(f"{p.name} {sha(p)}\n".encode())
    return {"path": str(path.relative_to(REPO)), "files": len(files), "sha256_of_name_and_sha256_lines": h.hexdigest()}


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True).stdout.strip()


def inputs() -> dict:
    out = {"retrieval_run_b": {"items": tree(RETRIEVAL_RUN / "items", "*.json"), "rerank": tree(RETRIEVAL_RUN / "rerank", "*.json")}, "files": {}}
    for rel in ("split.json", "comparisons.csv", "analysis.json", "manifest.json"):
        p = RETRIEVAL_RUN / rel
        out["files"][str(p.relative_to(REPO))] = sha(p)
    for key, d in T.RUN_DIRS.items():
        base = T.STREAM / d
        for rel in ("freshness.jsonl", "table_attempts.csv", "table_before_after.csv", "fault_trials.jsonl", "fault_scenarios.csv", "excluding-interrupted-reel/table_attempts.csv"):
            p = base / rel
            if p.exists():
                out["files"][str(p.relative_to(REPO))] = sha(p)
    out["registry"] = "verified against eval/paper/sources.json tree hashes before computing"
    return out


def compute(out: Path, ts: str, freeze: bool, commit: str | None = None) -> dict:
    problems = registry.check()
    if problems:
        raise SystemExit("source registry check failed (an input run changed):\n  " + "\n  ".join(problems))
    out.mkdir(parents=True, exist_ok=True)
    data = R.load(RETRIEVAL_RUN)
    cluster = R.cluster_comparisons(data, resamples=RESAMPLES, seed=SEED, verify=RESAMPLES == 10_000)
    changes = [r for r in cluster if r["significance_change"]]
    icc = R.icc_rows(data)
    per_video, consistency = R.video_rows(data)
    power = R.power_rows(data)
    sd = T.load_runs()
    wilcoxon = (T.paired_searchable(sd, "first", "5b", resamples=RESAMPLES, seed=SEED) + T.paired_searchable(sd, "5c-groq", "5c-cloudflare", resamples=RESAMPLES, seed=SEED)
                + T.paired_searchable(sd, "first", "5c-groq", resamples=RESAMPLES, seed=SEED, extra=True) + T.paired_searchable(sd, "first", "5c-cloudflare", resamples=RESAMPLES, seed=SEED, extra=True))
    mcnemar = []
    for a, b in (("first", "5b"), ("first", "5c-groq"), ("first", "5c-cloudflare"), ("5c-groq", "5c-cloudflare")):
        mcnemar += T.mcnemar_rows(sd, a, b)
    points = T.cost_points(sd)
    cost, resid = T.cost_model(points, resamples=RESAMPLES, seed=SEED)
    zero, claims, att = T.zero_event_rows(sd)
    ft, _ = T.fault_trials()
    import velora_stats_ext as X
    ctx = {"ts": ts, "commit": commit or git("rev-parse", "--short", "HEAD"), "cluster": cluster, "icc": icc, "consistency": consistency, "power": power, "wilcoxon": wilcoxon, "mcnemar": mcnemar,
           "cost": cost, "zero": zero, "claims": claims, "attempts": att, "outcome": sd["outcome"], "interrupted": sd["interrupted"],
           "bound_126": 100 * X.clopper_pearson_upper(0, sum(a["attempts_in_freshness_jsonl"] for a in att)),
           "bound_96": 100 * X.clopper_pearson_upper(0, sum(a["attempts_in_freshness_jsonl"] for a in att if a["run"] != "first"))}
    R.write_csv(out / "cluster_comparisons.csv", cluster)
    R.write_csv(out / "significance_changes.csv", changes) if changes else (out / "significance_changes.csv").write_text("no comparison changes significance\n")
    R.write_csv(out / "icc.csv", icc)
    R.write_csv(out / "per_video_differences.csv", per_video)
    R.write_csv(out / "per_video_consistency.csv", consistency)
    R.write_csv(out / "power.csv", power)
    T.write_csv(out / "freshness_wilcoxon.csv", wilcoxon)
    T.write_csv(out / "freshness_mcnemar.csv", mcnemar)
    T.write_csv(out / "cost_model.csv", cost)
    T.write_csv(out / "cost_residuals.csv", resid)
    T.write_csv(out / "attempts_monitored.csv", att)
    T.write_csv(out / "fault_trials.csv", ft)
    T.write_csv(out / "zero_event_bounds.csv", zero)
    T.write_csv(out / "zero_event_claims.csv", claims)
    verd = report9a.verdicts(ctx)
    summary = {"comparisons": len(cluster), "significant_question_level": sum(r["orig_significant"] for r in cluster), "significant_video_level": sum(r["cluster_significant"] for r in cluster),
               "significance_changes": len(changes), "verdicts": {v["claim"]: v["verdict"] for v in verd}, "headline": report9a.headline(ctx),
               "other_disagreements": [o["where"] for o in report9a.other_disagreements(ctx)]}
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    (out / "STATS-9A.md").write_text(report9a.build(ctx))
    return {"summary": summary, "points": len(points)}


def manifest(out: Path, ts: str, extra: dict) -> None:
    dirty = bool(git("status", "--porcelain", "--untracked-files=no", "--", "eval", ":!eval/results/stats-9a"))  # tracked changes only
    m = {"manifestVersion": 1, "goal": "stats-9a (stronger statistics for retrieval and streaming)", "status": "complete",
         "git": {"commit": git("rev-parse", "HEAD"), "branch": git("branch", "--show-current"), "dirty": dirty},
         "command": "eval/stats-9a/run", "startedAt": ts,
         "seeds": {"bootstrap_and_permutation": SEED, "retrieval_split_seed_recorded_in_run_b": json.loads((RETRIEVAL_RUN / "split.json").read_text())["seed"]},
         "resamples": {"cluster_bootstrap": RESAMPLES, "sign_flip": f"exact enumeration when at most 16 non-zero videos (the 9 test videos), {RESAMPLES} Monte Carlo draws otherwise",
                       "hodges_lehmann_bootstrap": RESAMPLES, "cost_model_bootstrap": RESAMPLES, "wilcoxon_and_mcnemar": "exact"},
         "inputs": inputs(), "outputs": {n: sha(out / n) for n in OUTPUT_FILES}, "counts": extra}
    (out / "manifest.json").write_text(json.dumps(m, indent=1) + "\n")


def freeze_check() -> str:
    p = subprocess.run(["node", "eval/freeze.cjs", "--check"], cwd=REPO, capture_output=True, text=True, timeout=300)
    last = (p.stdout + p.stderr).strip().splitlines()[-1:] or [""]
    if p.returncode != 0:
        raise SystemExit("node eval/freeze.cjs --check failed: " + last[0])
    return last[0]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", metavar="RUN_DIR", help="regenerate into a temporary folder and compare every output with RUN_DIR")
    ap.add_argument("--out-root", default=str(REPO / "eval" / "results" / "stats-9a"))
    ap.add_argument("--ts", default=None, help="run folder name (default: current UTC time)")
    ap.add_argument("--no-freeze", action="store_true")
    a = ap.parse_args(argv)
    ts = a.ts or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    if a.check:
        ref = Path(a.check).resolve()
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td) / ref.name
            recorded = json.loads((ref / "manifest.json").read_text())["git"]["commit"][:8]  # the report names the commit the run was made from
            compute(tmp, ref.name, not a.no_freeze, commit=recorded)
            bad = [n for n in OUTPUT_FILES if not (ref / n).exists() or (ref / n).read_bytes() != (tmp / n).read_bytes()]
            old = json.loads((ref / "manifest.json").read_text())
            for rel, h in old["inputs"]["files"].items():
                if sha(REPO / rel) != h:
                    bad.append(f"input changed: {rel}")
            if bad:
                print("outputs differ from a fresh run:\n  " + "\n  ".join(bad))
                return 1
        print(f"check: a fresh run reproduces every output of {ref.name} byte for byte, and every input still has its recorded sha256")
        return 0
    out = Path(a.out_root) / ts
    if out.exists():
        raise SystemExit(f"{out} exists; results are never overwritten")
    info = compute(out, ts, not a.no_freeze)
    manifest(out, ts, {"cost_model_attempts": info["points"], **{k: v for k, v in info["summary"].items() if isinstance(v, int)}})
    fr = "skipped (--no-freeze)" if a.no_freeze else freeze_check()
    print(f"wrote {out}")
    print("freeze:", fr)
    print(json.dumps(info["summary"]["verdicts"], indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
