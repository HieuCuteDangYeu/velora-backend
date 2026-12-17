"""Analysis of the retrieval-model supplement, from files saved in the run folder only (no network, no index).

Reads cases.csv, chunk_index.csv, rankings/*.jsonl.gz, latency/, meta files; writes
  scores.csv        one row per (ranking, scope, case): rr, r1, r5, iou, ...
  arms.csv          per ranking and scope: mean and video-level bootstrap interval of MRR, R@5, IoU
  contrasts.csv     paired differences, video-level bootstrap interval, sign-flip p, McNemar for R@5, Holm within each family, MDE
  RESULTS.md        the tables in plain text
Families (Holm): one per (contrast group, scope), over the three metrics MRR, R@5, IoU and the contrasts of the group.
"""
from __future__ import annotations

import csv
import glob
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import retrieval_lib as R  # noqa: E402
from retrieval_models import SCOPES, gz_read, read_csv, write_csv  # noqa: E402

METRICS = (("rr", "MRR"), ("r5", "R@5"), ("iou", "IoU"))
# (group, label, a, b): a minus b
CONTRASTS = (
    ("embedding", "multilingual-e5-large vs BGE-M3 (dense, no reranker)", "dense_e5_large", "dense_bge_m3"),
    ("reranker", "mMARCO MiniLM vs no reranker", "dense_bge_m3__mmarco", "dense_bge_m3"),
    ("reranker", "bge-reranker-v2-m3 vs no reranker", "dense_bge_m3__bge_reranker", "dense_bge_m3"),
    ("reranker", "bge-reranker-v2-m3 vs mMARCO MiniLM", "dense_bge_m3__bge_reranker", "dense_bge_m3__mmarco"),
)


def load(run: Path):
    cases = {c["caseId"]: c for c in read_csv(run / "cases.csv")}
    chunks = {r["id"]: {"reelId": r["reelId"], "startTime": float(r["startTime"]) if r["startTime"] else None, "endTime": float(r["endTime"]) if r["endTime"] else None}
              for r in read_csv(run / "chunk_index.csv")}
    mixed = json.load(open(run / "mixed_scopes.json"))
    by_reel: dict[str, list[str]] = {}
    for i, c in chunks.items():
        by_reel.setdefault(c["reelId"], []).append(i)
    return cases, chunks, mixed, by_reel


def scope_ids(scope: str, case: dict, chunks: dict, mixed: dict, by_reel: dict) -> list[str]:
    if scope == "reel":
        return by_reel[case["goldReel"]]
    if scope == "mixed4":
        return [i for reel in mixed[case["caseId"]] for i in by_reel[reel]]
    return list(chunks)


def score_all(run: Path) -> list[dict]:
    cases, chunks, mixed, by_reel = load(run)
    rows = []
    for path in sorted(glob.glob(str(run / "rankings" / "*.jsonl.gz"))):
        name = Path(path).name[: -len(".jsonl.gz")]
        for r in gz_read(Path(path)):
            c = cases[r["caseId"]]
            gold = {"startSec": float(c["startSec"]), "endSec": float(c["endSec"])}
            s = R.score_case(r["ids"], chunks, gold, c["goldReel"], scope_ids(r["scope"], c, chunks, mixed, by_reel))
            rows.append({"ranking": name, "scope": r["scope"], "caseId": r["caseId"], "video": c["video"], "split": c["split"], "type": c["type"], **{k: s[k] for k in ("rr", "r1", "r5", "iou", "hit30", "pool_has_relevant")}})
    return rows


def tables(rows: list[dict]):
    idx: dict[tuple, dict[str, dict]] = {}
    for r in rows:
        idx.setdefault((r["ranking"], r["scope"]), {})[r["caseId"]] = r
    arms, contrasts = [], []
    for (name, scope), d in sorted(idx.items()):
        cids = sorted(d)
        for key, label in METRICS:
            s = R.summarise([float(d[c][key]) for c in cids], [d[c]["video"] for c in cids])
            arms.append({"ranking": name, "scope": scope, "metric": label, **s})
    for group, label, a, b in CONTRASTS:
        for scope in SCOPES:
            da, db = idx.get((a, scope)), idx.get((b, scope))
            if not da or not db:
                continue
            cids = sorted(set(da) & set(db))
            for key, mlabel in METRICS:
                t = R.paired_test([float(da[c][key]) for c in cids], [float(db[c][key]) for c in cids], [da[c]["video"] for c in cids], binary=(key == "r5"))
                contrasts.append({"group": group, "contrast": label, "a": a, "b": b, "scope": scope, "metric": mlabel, **t})
    fams: dict[tuple, list[dict]] = {}
    for r in contrasts:
        fams.setdefault((r["group"], r["scope"]), []).append(r)
    for fam in fams.values():
        R.holm_in_place(fam)
    for r in contrasts:
        r["significant"] = int(r["p_holm"] < 0.05 and (r["lo"] > 0 or r["hi"] < 0))
    return arms, contrasts


MODEL_FIELDS = ["name", "kind", "model_id", "passage_prefix", "query_prefix", "chunks", "dimensions", "index_mb", "index_seconds", "chunks_per_second", "requests", "p50_ms", "p95_ms", "per_request"]
MODEL_IDS = {"bge_m3": ("embedding", "BAAI/bge-m3"), "e5_large": ("embedding", "intfloat/multilingual-e5-large"),
             "mmarco": ("reranker", "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1"), "bge_reranker": ("reranker", "BAAI/bge-reranker-v2-m3")}


def model_table(run: Path) -> list[dict]:
    """One row per model: size of the side index (embedding models), indexing speed and single-request latency, from files in the run folder."""
    rows = []
    for name, (kind, mid) in MODEL_IDS.items():
        meta_f = run / "index_meta" / f"{name}.meta.json"
        lat_f = run / "latency" / f"{'embed' if kind == 'embedding' else 'rerank'}_{name}.json"
        if not lat_f.exists():
            continue
        meta = json.load(open(meta_f)) if meta_f.exists() else {}
        lat = json.load(open(lat_f))
        rows.append({"name": name, "kind": kind, "model_id": mid, "passage_prefix": meta.get("passagePrefix", ""), "query_prefix": meta.get("queryPrefix", ""),
                     "chunks": meta.get("chunks"), "dimensions": meta.get("dimensions"), "index_mb": meta["vectorBytes"] / 2 ** 20 if meta else None,
                     "index_seconds": meta.get("indexSeconds"), "chunks_per_second": meta.get("chunksPerSecond"), "requests": lat["requests"],
                     "p50_ms": lat["p50Ms"], "p95_ms": lat["p95Ms"], "per_request": lat["perRequest"]})
    return rows


ARM_FIELDS = ["ranking", "scope", "metric", "n", "videos", "mean", "lo", "hi"]
CON_FIELDS = ["group", "contrast", "scope", "metric", "n", "videos", "diff", "lo", "hi", "p_flip", "p_exact", "p_holm", "significant", "a_only", "b_only", "p_mcnemar", "mde", "a", "b"]
SCORE_FIELDS = ["ranking", "scope", "caseId", "video", "split", "type", "rr", "r1", "r5", "iou", "hit30", "pool_has_relevant"]


def results_md(run: Path, arms: list[dict], contrasts: list[dict]) -> str:
    out = ["# Retrieval models: results (generated from the saved rankings)", ""]
    for scope in SCOPES:
        out += [f"## Scope: {scope}", "", "| ranking | MRR | R@5 | IoU |", "|---|---|---|---|"]
        names = sorted({a["ranking"] for a in arms if a["scope"] == scope})
        for n in names:
            cells = []
            for _, m in METRICS:
                a = next(x for x in arms if x["ranking"] == n and x["scope"] == scope and x["metric"] == m)
                cells.append(f"{a['mean']:.3f} [{a['lo']:.3f}, {a['hi']:.3f}]")
            out.append(f"| {n} | " + " | ".join(cells) + " |")
        out.append("")
    out += ["## Paired contrasts (a minus b; video-level bootstrap interval; sign-flip p; Holm within group and scope)", "",
            "| group | scope | contrast | metric | diff | 95% CI | p | Holm p | MDE | sig |", "|---|---|---|---|---|---|---|---|---|---|"]
    for c in contrasts:
        out.append(f"| {c['group']} | {c['scope']} | {c['contrast']} | {c['metric']} | {c['diff']:+.3f} | [{c['lo']:+.3f}, {c['hi']:+.3f}] | {c['p_flip']:.3f} | {c['p_holm']:.3f} | {c.get('mde', float('nan')):.3f} | {'yes' if c['significant'] else 'no'} |")
    lat = []
    for f in sorted(glob.glob(str(run / "latency" / "*.json"))):
        lat.append(json.load(open(f)))
    if lat:
        out += ["", "## Query latency (idle machine, one request at a time, after 5 warm-up requests)", "", "| model | kind | per request | p50 ms | p95 ms |", "|---|---|---|---|---|"]
        out += [f"| {l['name']} | {l['kind']} | {l['perRequest']} | {l['p50Ms']} | {l['p95Ms']} |" for l in lat]
    return "\n".join(out) + "\n"


def cmd_analyze(run: Path, check: bool) -> None:
    rows = score_all(run)
    arms, contrasts = tables(rows)
    outputs = {"scores.csv": (rows, SCORE_FIELDS), "arms.csv": (arms, ARM_FIELDS), "contrasts.csv": (contrasts, CON_FIELDS), "models.csv": (model_table(run), MODEL_FIELDS)}
    if check:  # rerun must reproduce the saved files exactly
        bad = []
        for fname, (data, fields) in outputs.items():
            tmp = run / f".check_{fname}"
            write_csv(tmp, data, fields)
            if tmp.read_bytes() != (run / fname).read_bytes():
                bad.append(fname)
            tmp.unlink()
        if bad:
            raise SystemExit(f"analysis differs from saved: {bad}")
        print("retrieval analysis reproduces the saved files")
        return
    for fname, (data, fields) in outputs.items():
        write_csv(run / fname, data, fields)
    (run / "RESULTS.md").write_text(results_md(run, arms, contrasts))
    print(f"{len(rows)} scored rows, {len(arms)} arm cells, {len(contrasts)} contrasts")
