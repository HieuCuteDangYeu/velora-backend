#!/usr/bin/env python3
"""Goal 12 step 2a: answer-model comparison in the fixture replay (68 content + 24 abstention cases), scores only.

    collect <run> --arm NAME=GENDIR:SCOREDIR ...   read generation and Judge v2.4 score runs, write answer_rows.csv and arms.json
                                                    (no question, answer or evidence text is copied: ids, scores, timings, token counts)
    analyze <run> [--check]                          tables and paired tests from answer_rows.csv and arms.json only

Metrics per (arm, config): combined, nugget recall, faithfulness (answered cases), false abstention (content cases), abstention recall
(24 ABSTENTION cases), refusal rate (all 92 cases), latency p50/p95 (case wall time), hosted tokens and cost per 1,000 answers.
Tests: video-level bootstrap interval and sign-flip p (McNemar for the 0/1 metrics) on the cases both arms have a value for.
Holm families: model-vs-Llama-3.3-70B contrasts (3 models) per config and metric; sufficiency effect (4 models) per metric.
"""
from __future__ import annotations

import argparse
import csv
import glob
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import retrieval_lib as R  # noqa: E402  (generic paired statistics live there)
from retrieval_models import write_csv  # noqa: E402

# Cloudflare Workers AI list prices, https://developers.cloudflare.com/workers-ai/platform/pricing/ (page read 2026-12-17), USD per million tokens
PRICES = {
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast": (0.293, 2.253),
    "@cf/meta/llama-4-scout-17b-16e-instruct": (0.270, 0.850),
    "@cf/openai/gpt-oss-120b": (0.350, 0.750),
}
USD_PER_1000_NEURONS = 0.011
ARM_ORDER = ["llama33_70b", "scout", "gpt_oss_120b", "gemma_e2b"]
CONFIGS = ["full", "no_sufficiency_check"]
ROW_FIELDS = ["arm", "config", "caseId", "cluster", "answerType", "bucket", "status", "judged", "combined", "pass", "faithfulness", "nuggetRecall", "abstained",
              "degraded", "latencyMs", "draftMs", "answerChars", "hostedCalls", "promptTokens", "completionTokens", "neurons", "fallbacks", "emptyContent"]


def read_items(d: Path) -> list[dict]:
    return [json.load(open(f))["result"] for f in sorted(glob.glob(str(d / "items" / "*.json")))]


def cost_usd(model: str | None, prompt_tokens: float, completion_tokens: float) -> float:
    if model not in PRICES:
        return 0.0
    pin, pout = PRICES[model]
    return (prompt_tokens * pin + completion_tokens * pout) / 1e6


def collect_arm(arm: str, gen_dir: Path, score_dir: Path) -> tuple[list[dict], dict]:
    gen = {(g["config"], g["caseId"]): g for g in read_items(gen_dir)}
    sc = {(s["config"], s["caseId"]): s for s in read_items(score_dir)}
    rows = []
    for key, g in sorted(gen.items()):
        s = sc.get(key, {})
        calls = g.get("hostedCalls") or []
        t = g.get("trace") or {}
        rows.append({"arm": arm, "config": g["config"], "caseId": g["caseId"], "cluster": s.get("cluster", ""), "answerType": g.get("answerType"), "bucket": g.get("bucket"),
                     "status": g["status"], "judged": int(bool(s.get("judgedType"))), "combined": s.get("combined"), "pass": None if s.get("pass") is None else int(bool(s["pass"])),
                     "faithfulness": s.get("faithfulness"), "nuggetRecall": s.get("nuggetRecall"), "abstained": None if "abstained" not in s else int(bool(s["abstained"])),
                     "degraded": None if "degraded" not in s else int(bool(s["degraded"])), "latencyMs": g.get("wallMs"),
                     "draftMs": (t.get("nodeTimings") or {}).get("draftAnswerNode"), "answerChars": len(g.get("answer") or ""), "hostedCalls": len(calls),
                     "promptTokens": sum(c.get("promptTokens") or 0 for c in calls), "completionTokens": sum(c.get("completionTokens") or 0 for c in calls),
                     "neurons": sum(c.get("neurons") or 0 for c in calls), "fallbacks": len(g.get("hostedFallbacks") or []), "emptyContent": sum(1 for c in calls if c.get("emptyContent"))})
    man = json.load(open(gen_dir / "manifest.json"))
    meta = {"arm": arm, "generationRun": gen_dir.name, "scoreRun": score_dir.name, "label": man.get("flags", {}).get("label"), "envOverrides": man.get("flags", {}).get("envOverrides"),
            "models": man.get("models"), "hostedModelsSeen": sorted({c.get("model") for g in gen.values() for c in (g.get("hostedCalls") or []) if c.get("model")}),
            "startedAt": man.get("startedAt"), "finishedAt": man.get("finishedAt"), "build": man.get("build")}
    return rows, meta


def cmd_collect(run: Path, arms: list[str]) -> None:
    rows, metas = [], []
    for spec in arms:
        name, paths = spec.split("=", 1)
        g, s = paths.split(":", 1)
        r, m = collect_arm(name, Path(g), Path(s))
        rows += r
        metas.append(m)
    write_csv(run / "answer_rows.csv", rows, ROW_FIELDS)
    (run / "arms.json").write_text(json.dumps(metas, indent=1, sort_keys=True) + "\n")
    print(f"{len(rows)} rows from {len(metas)} arms")


# --- analysis (from the csv only) ----------------------------------------------------------------------------------

def num(x):
    return None if x in ("", None) else float(x)


def load_rows(run: Path) -> list[dict]:
    with open(run / "answer_rows.csv", newline="") as f:
        rows = list(csv.DictReader(f))
    for r in rows:
        for k in ("combined", "pass", "faithfulness", "nuggetRecall", "abstained", "degraded", "latencyMs", "draftMs", "answerChars"):
            r[k] = num(r[k])
        for k in ("judged", "hostedCalls", "promptTokens", "completionTokens", "fallbacks", "emptyContent"):
            r[k] = int(r[k] or 0)
        r["neurons"] = float(r["neurons"] or 0)
    return rows


def quantile(xs: list[float], q: float):
    xs = sorted(xs)
    if not xs:
        return None
    pos = (len(xs) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo)


def cell_metrics(rows: list[dict]) -> dict:
    content = [r for r in rows if r["judged"]]
    abst_cases = [r for r in rows if r["answerType"] == "ABSTENTION"]
    out = {"cases": len(rows), "content_cases": len(content), "abstention_cases": len(abst_cases)}
    for key, field in (("combined", "combined"), ("nugget_recall", "nuggetRecall"), ("faithfulness", "faithfulness")):
        v = [(float(r[field]), r["cluster"]) for r in content if r[field] is not None]
        if v:
            s = R.summarise([x for x, _ in v], [c for _, c in v])
            out.update({key: s["mean"], f"{key}_lo": s["lo"], f"{key}_hi": s["hi"], f"{key}_n": s["n"]})
    fa = [r for r in content if r["abstained"] is not None]
    out["false_abstention"] = sum(r["abstained"] for r in fa) / len(fa) if fa else None
    out["false_abstentions"] = int(sum(r["abstained"] for r in fa))
    ar = [r for r in abst_cases if r["abstained"] is not None]
    out["abstention_recall"] = sum(r["abstained"] for r in ar) / len(ar) if ar else None
    out["abstention_hits"] = int(sum(r["abstained"] for r in ar))
    allab = [r for r in rows if r["abstained"] is not None]
    out["refusal_rate"] = sum(r["abstained"] for r in allab) / len(allab) if allab else None
    lat = [r["latencyMs"] for r in rows if r["latencyMs"] is not None and r["status"] == "ok"]
    out["latency_p50_s"] = quantile(lat, 0.5) / 1000 if lat else None
    out["latency_p95_s"] = quantile(lat, 0.95) / 1000 if lat else None
    # content questions that ended in the workflow's fixed fallback reply (the draft failed the contract twice), not a refusal
    out["fallback_replies_content"] = sum(1 for r in content if r["degraded"])
    lens = [r["answerChars"] for r in content if r["answerChars"]]
    out["answer_chars_p50"] = quantile(lens, 0.5) if lens else None
    out["not_ok"] = sum(1 for r in rows if r["status"] != "ok")
    out["hosted_fallbacks"] = sum(r["fallbacks"] for r in rows)
    out["empty_content_calls"] = sum(r["emptyContent"] for r in rows)
    out["prompt_tokens_per_case"] = sum(r["promptTokens"] for r in rows) / len(rows) if rows else None
    out["completion_tokens_per_case"] = sum(r["completionTokens"] for r in rows) / len(rows) if rows else None
    return out


def arm_cost(arm_rows: list[dict], model: str | None) -> dict:
    """List-price cost of an arm. Per 1,000 cases (what the mix of 92 costs) and per 1,000 drafted answers (cases that reached the hosted answer call)."""
    n = len(arm_rows)
    drafted = sum(1 for r in arm_rows if r["hostedCalls"] > 0)
    pt, ct = sum(r["promptTokens"] for r in arm_rows), sum(r["completionTokens"] for r in arm_rows)
    neurons = sum(r["neurons"] for r in arm_rows)
    usd_tokens, usd_neurons = cost_usd(model, pt, ct), neurons / 1000 * USD_PER_1000_NEURONS
    return {"drafted_answers": drafted, "usd_per_1000_by_tokens": usd_tokens / n * 1000 if n else None, "usd_per_1000_by_neurons": usd_neurons / n * 1000 if n else None,
            "usd_per_1000_answers_by_tokens": usd_tokens / drafted * 1000 if drafted else None, "usd_per_1000_answers_by_neurons": usd_neurons / drafted * 1000 if drafted else None}


METRIC_SPECS = (  # (label, field, binary, population)
    ("combined", "combined", False, "content"), ("nugget recall", "nuggetRecall", False, "content"), ("faithfulness", "faithfulness", False, "content"),
    ("false abstention", "abstained", True, "content"), ("abstention recall", "abstained", True, "abstention"),
)


def pair_values(a_rows: list[dict], b_rows: list[dict], field: str, population: str):
    pick = (lambda r: r["judged"]) if population == "content" else (lambda r: r["answerType"] == "ABSTENTION")
    bm = {r["caseId"]: r for r in b_rows if pick(r) and r[field] is not None}
    pairs = [(r, bm[r["caseId"]]) for r in a_rows if pick(r) and r[field] is not None and r["caseId"] in bm]
    return [float(p[0][field]) for p in pairs], [float(p[1][field]) for p in pairs], [p[0]["cluster"] or p[0]["caseId"] for p in pairs]


def contrast(label, group, a_rows, b_rows, a_name, b_name, config):
    out = []
    for mlabel, field, binary, pop in METRIC_SPECS:
        a, b, cl = pair_values(a_rows, b_rows, field, pop)
        if len(a) < 4:
            continue
        t = R.paired_test(a, b, cl, binary=binary)
        out.append({"group": group, "contrast": label, "config": config, "a": a_name, "b": b_name, "metric": mlabel, **t})
    return out


def compute(run: Path) -> dict:
    rows = load_rows(run)
    arms = [a for a in ARM_ORDER if any(r["arm"] == a for r in rows)]
    metas = {m["arm"]: m for m in json.loads((run / "arms.json").read_text())}
    by = {(a, c): [r for r in rows if r["arm"] == a and r["config"] == c] for a in arms for c in CONFIGS}
    cells = []
    for (a, c), rs in by.items():
        if not rs:
            continue
        model = next(iter(metas[a].get("hostedModelsSeen") or []), None)
        cells.append({"arm": a, "config": c, "hosted_model": model or "local gemma4:e2b-it-qat", **cell_metrics(rs), **arm_cost(rs, model)})
    cons = []
    ref = "llama33_70b"
    for c in CONFIGS:
        for a in arms:
            if a != ref and by.get((a, c)) and by.get((ref, c)):
                cons += contrast(f"{a} vs {ref}", "model", by[(a, c)], by[(ref, c)], a, ref, c)
    for a in arms:
        if by.get((a, "no_sufficiency_check")) and by.get((a, "full")):
            cons += contrast(f"{a}: no_sufficiency_check vs full", "sufficiency", by[(a, "no_sufficiency_check")], by[(a, "full")], a, a, "no_sufficiency_check vs full")
    fam: dict[tuple, list[dict]] = {}
    for r in cons:
        fam.setdefault((r["group"], r["config"], r["metric"]), []).append(r)
    for f in fam.values():
        R.holm_in_place(f)
    for r in cons:
        r["significant"] = int(r["p_holm"] < 0.05 and (r["lo"] > 0 or r["hi"] < 0))
    return {"cells": cells, "contrasts": cons}


CELL_FIELDS = ["arm", "config", "hosted_model", "cases", "content_cases", "abstention_cases", "not_ok", "combined", "combined_lo", "combined_hi", "nugget_recall", "nugget_recall_lo", "nugget_recall_hi",
               "faithfulness", "faithfulness_lo", "faithfulness_hi", "faithfulness_n", "false_abstention", "false_abstentions", "abstention_recall", "abstention_hits", "refusal_rate",
               "answer_chars_p50", "fallback_replies_content", "latency_p50_s", "latency_p95_s", "hosted_fallbacks", "empty_content_calls", "prompt_tokens_per_case", "completion_tokens_per_case", "drafted_answers", "usd_per_1000_by_tokens", "usd_per_1000_by_neurons", "usd_per_1000_answers_by_tokens", "usd_per_1000_answers_by_neurons"]
CON_FIELDS = ["group", "contrast", "config", "metric", "n", "videos", "diff", "lo", "hi", "p_flip", "p_exact", "p_holm", "significant", "a_only", "b_only", "p_mcnemar", "mde", "a", "b"]


def cmd_analyze(run: Path, check: bool) -> None:
    res = compute(run)
    outputs = {"answer_cells.csv": (res["cells"], CELL_FIELDS), "answer_contrasts.csv": (res["contrasts"], CON_FIELDS)}
    if check:
        bad = []
        for fname, (data, fields) in outputs.items():
            tmp = run / f".check_{fname}"
            write_csv(tmp, data, fields)
            if tmp.read_bytes() != (run / fname).read_bytes():
                bad.append(fname)
            tmp.unlink()
        if bad:
            raise SystemExit(f"answer-model analysis differs from saved: {bad}")
        print("answer-model analysis reproduces the saved files")
        return
    for fname, (data, fields) in outputs.items():
        write_csv(run / fname, data, fields)
    print(f"{len(res['cells'])} cells, {len(res['contrasts'])} contrasts")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["collect", "analyze"])
    ap.add_argument("run", type=Path)
    ap.add_argument("--arm", action="append", default=[])
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    cmd_collect(a.run, a.arm) if a.cmd == "collect" else cmd_analyze(a.run, a.check)
