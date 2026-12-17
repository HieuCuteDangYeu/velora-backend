"""Audit of the past model comparisons (Goal 12, step 1).

`extract` copies the per-row SCORES (id, video, type, split, judge numbers, answered/refused flags; never a question,
a reference or an answer) of the saved development runs in `.benchmarks/` into the run folder, with a sha256 of each source
file. `analyze` then needs only the run folder: paired differences, video-level bootstrap intervals, video-level sign-flip
tests and McNemar tests, Holm within each comparison, and a check of every number the development document quotes.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stats"))
from velora_stats import cluster_bootstrap_stat, holm_correction, mcnemar_test  # noqa: E402
from velora_stats_ext import cluster_sign_flip_test  # noqa: E402

SEED = 20261217
RESAMPLES = 2_000
CORRECT = 0.7          # the development documents call factual >= 0.7 "judged correct"
HALF = 0.5


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


# --- extract ----------------------------------------------------------------------------------------------------

ROW_FIELDS = ["id", "video", "type", "split", "factual", "relevancy", "summary", "answered", "refused", "scope_refused", "judge_model"]


def extract_file(src: Path, dest_dir: Path) -> dict:
    d = json.loads(src.read_text())
    rows = []
    for it in d["items"]:
        j = it.get("judge") or {}
        s = it.get("score") or {}
        rows.append({
            "id": it["id"], "video": it["row"]["fixtureId"], "type": it["row"]["type"], "split": it["row"].get("split", ""),
            "factual": "" if j.get("factualCorrectness") is None else j["factualCorrectness"],
            "relevancy": "" if j.get("responseRelevancy") is None else j["responseRelevancy"],
            "summary": "" if j.get("summaryCorrectness") is None else j["summaryCorrectness"],
            "answered": int(bool(s.get("answered"))), "refused": int(bool(s.get("refused"))), "scope_refused": int(bool(s.get("scopeRefused"))),
            "judge_model": j.get("model") or "",
        })
    dest = dest_dir / f"{src.stem}.csv"
    with open(dest, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=ROW_FIELDS)
        w.writeheader()
        w.writerows(rows)
    return {"file": src.name, "sha256": sha256(src), "startedAt": d["meta"].get("startedAt"), "items": len(rows),
            "judged": sum(1 for r in rows if r["factual"] != ""), "overall": d["summary"].get("overall")}


# --- load -------------------------------------------------------------------------------------------------------

def load_rows(run: Path, stem: str) -> dict[str, dict]:
    out = {}
    with open(run / "rows" / f"{stem}.csv", newline="") as f:
        for r in csv.DictReader(f):
            for k in ("factual", "relevancy", "summary"):
                r[k] = None if r[k] == "" else float(r[k])
            for k in ("answered", "refused", "scope_refused"):
                r[k] = int(r[k])
            out[r["id"]] = r
    return out


# --- paired comparison ------------------------------------------------------------------------------------------

def _stat_mean(xs):
    return math.fsum(xs) / len(xs)


def paired(a: dict, b: dict, *, metric: str = "factual", select=lambda r: True, threshold: float | None = None) -> dict | None:
    """a minus b over the rows both arms have a judged value for. `threshold` turns the score into a 0/1 pass."""
    ids = [i for i in a if i in b and select(a[i]) and a[i][metric] is not None and b[i][metric] is not None]
    if not ids:
        return None
    va = [a[i][metric] for i in ids]
    vb = [b[i][metric] for i in ids]
    if threshold is not None:
        va = [float(x >= threshold - 1e-9) for x in va]
        vb = [float(x >= threshold - 1e-9) for x in vb]
    diffs = [x - y for x, y in zip(va, vb)]
    videos = [a[i]["video"] for i in ids]
    boot = cluster_bootstrap_stat(diffs, videos, _stat_mean, resamples=RESAMPLES, seed=SEED)
    flip = cluster_sign_flip_test(diffs, videos, resamples=10_000, seed=SEED)
    out = {"n": len(ids), "videos": len(set(videos)), "mean_a": _stat_mean(va), "mean_b": _stat_mean(vb), "diff": _stat_mean(diffs),
           "lo": boot["lo"], "hi": boot["hi"], "p_flip": flip["p"], "p_exact": flip["exact"], "min_p": flip["min_p"]}
    if threshold is not None:
        mc = mcnemar_test([x > 0.5 for x in va], [x > 0.5 for x in vb])
        out.update({"a_only": mc["a_only"], "b_only": mc["b_only"], "p_mcnemar": mc["p"]})
    return out


def holm(rows: list[dict], key: str = "p_flip", out_key: str = "p_holm") -> None:
    ps = [r[key] for r in rows if r.get(key) is not None]
    adj = holm_correction(ps)["adjusted"] if ps else []
    it = iter(adj)
    for r in rows:
        r[out_key] = next(it) if r.get(key) is not None else None
