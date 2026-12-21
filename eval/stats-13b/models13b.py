#!/usr/bin/env python3
"""Goal 13B step 2 (T13 rows): embedding and reranker models on the held-out questions, side indexes only.

Same design as Goal 12 (`eval/models/retrieval_models.py`, reused here), with two changes recorded in the manifest:
  * the BGE-M3 dense baseline is the production index's own dense ranking taken from the collected pools (`vectorRank`), because
    Goal 12 showed the side index reproduces it (top-1 identical in all 484 reel and mixed lists); only multilingual-e5-large is embedded
    on the side index (every active chunk of the live index, 7,591 chunks of 375 reels, read on 2026-12-21);
  * the mMARCO (production reranker) scores are the ones collected from the production reranker for the top 12 of that dense list.

    prepare  <run> --collect DIR --cases FILE --map FILE --chunks FILE --store DIR
    from-pools <run> --collect DIR            dense_bge_m3 and dense_bge_m3__mmarco rankings from the collected pools and reranker scores
    (embed / rank / rerank / latency: eval/models/retrieval_models.py with --store and the same run folder)
    analyze  <run> [--check]                  arms, contrasts per population (old held-out, new, pooled), Holm per (group, scope, population)
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402

sys.path.insert(0, str(C.REPO / "eval" / "models"))
import retrieval_lib as R  # noqa: E402
import retrieval_models as RM  # noqa: E402
import retrieval_analyze as RA  # noqa: E402

OLD_DATASET = C.REPO / "eval/rag/datasets/rag-diverse-v1.jsonl"
POPULATIONS = ("old_heldout", "new", "pooled")


def load_collect(collect: Path):
    items = []
    for f in sorted((collect / "items").glob("*.json")):
        items.append(json.loads(f.read_text())["result"] | {"itemId": json.loads(f.read_text())["id"]})
    return items


def cmd_prepare(run: Path, collect: Path, cases_file: Path, map_file: Path, chunks_file: Path, store: Path) -> None:
    run.mkdir(parents=True, exist_ok=True)
    store.mkdir(parents=True, exist_ok=True)
    chunks = [json.loads(l) for l in open(chunks_file) if l.strip()]
    json.dump({c["id"]: c["retrievalText"] for c in chunks}, open(store / "chunk_texts.json", "w"))
    RM.write_csv(run / "chunk_index.csv", [{"id": c["id"], "reelId": c["reelId"], "startTime": c["startTime"], "endTime": c["endTime"], "ordinal": c["ordinal"]} for c in chunks],
                 ["id", "reelId", "startTime", "endTime", "ordinal"])
    questions = {}
    for line in open(cases_file):
        if line.strip():
            r = json.loads(line)
            questions[r["id"]] = r["question"]
    old_videos = {json.loads(l)["fixtureId"] for l in open(OLD_DATASET) if l.strip()}
    cases = {}
    for r in load_collect(collect):
        assert questions[r["caseId"]] == r["question"], r["caseId"]
        cases.setdefault(r["caseId"], {"caseId": r["caseId"], "video": r["fixtureId"], "goldReel": r["goldReelId"], "startSec": r["gold"]["startSec"], "endSec": r["gold"]["endSec"],
                                       "type": r["type"], "language": r["language"], "split": "old_heldout" if r["fixtureId"] in old_videos else "new", "durationBand": r["durationBand"]})
    rows = sorted(cases.values(), key=lambda c: c["caseId"])
    RM.write_csv(run / "cases.csv", rows, ["caseId", "video", "goldReel", "startSec", "endSec", "type", "language", "split", "durationBand"])
    mixed = json.loads(subprocess.check_output(["node", str(HERE / "scope_reels.cjs"), str(cases_file), str(map_file), "mixed:4"]))
    json.dump({cid: sorted(mixed[cid]) for cid in sorted(cases)}, open(run / "mixed_scopes.json", "w"), indent=0)
    json.dump({cid: questions[cid] for cid in cases}, open(store / "questions.json", "w"))
    print(f"{len(rows)} cases, {len({c['video'] for c in rows})} videos, {len(chunks)} chunks of {len({c['reelId'] for c in chunks})} reels")


def cmd_from_pools(run: Path, collect: Path, dense_only: bool = False) -> None:
    """Dense BGE-M3 ranking and its mMARCO reranking from what the production index and production reranker returned."""
    items = load_collect(collect)
    rerank = {}
    for f in sorted((collect / "rerank").glob("*.json")) if not dense_only else []:
        raw = json.loads(f.read_text())
        rerank[raw["itemId"]] = {str(k): float(v) for k, v in raw["scores"].items()}
    dense, mm = [], []
    scope_name = {"reel": "reel", "mixed:4": "mixed4", "whole": "whole"}
    for it in sorted(items, key=lambda x: x["itemId"]):
        vr = sorted((c for c in it["candidates"] if c.get("vectorRank")), key=lambda c: (c["vectorRank"], str(c["id"])))
        ids = [c["id"] for c in vr][:100]
        scope = scope_name[it["scope"]]
        dense.append({"caseId": it["caseId"], "scope": scope, "ids": ids})
        scores = rerank.get(it["itemId"], {})
        head = ids[:R.RERANK_TOP]
        if dense_only:
            continue
        if any(i not in scores for i in head):
            raise SystemExit(f"missing production rerank scores for {it['itemId']}")
        mm.append({"caseId": it["caseId"], "scope": scope, "ids": R.rerank_head(ids, {i: scores[i] for i in head})[:30]})
    (run / "rankings").mkdir(exist_ok=True)
    RM.gz_write(run / "rankings" / "dense_bge_m3.jsonl.gz", dense)
    if not dense_only:
        RM.gz_write(run / "rankings" / "dense_bge_m3__mmarco.jsonl.gz", mm)
    print(f"{len(dense)} dense lists, {len(mm)} mMARCO lists")


def cmd_analyze(run: Path, check: bool) -> None:
    rows = RA.score_all(run)
    out_arms, out_con = [], []
    fields_arm = ["population"] + RA.ARM_FIELDS
    fields_con = ["population"] + RA.CON_FIELDS
    for pop in POPULATIONS:
        sub = [r for r in rows if pop == "pooled" or r["split"] == pop]
        arms, contrasts = RA.tables(sub)
        out_arms += [{"population": pop, **a} for a in arms]
        out_con += [{"population": pop, **c} for c in contrasts]
    outputs = {"scores.csv": (rows, RA.SCORE_FIELDS), "arms.csv": (out_arms, fields_arm), "contrasts.csv": (out_con, fields_con)}
    for fname, (data, fields) in outputs.items():
        tmp = run / (f".check_{fname}" if check else fname)
        RM.write_csv(tmp, data, fields)
        if check:
            same = tmp.read_bytes() == (run / fname).read_bytes()
            tmp.unlink()
            if not same:
                raise SystemExit(f"analysis differs from saved: {fname}")
    print("models analysis reproduces the saved files" if check else f"{len(rows)} scored rows, {len(out_arms)} arm cells, {len(out_con)} contrasts")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["prepare", "from-pools", "analyze"])
    ap.add_argument("run", type=Path)
    ap.add_argument("--collect", type=Path)
    ap.add_argument("--cases", type=Path)
    ap.add_argument("--map", type=Path)
    ap.add_argument("--chunks", type=Path)
    ap.add_argument("--store", type=Path, default=Path.home() / "tei-side-index-v3")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--dense-only", action="store_true")
    a = ap.parse_args(argv)
    if a.cmd == "prepare":
        cmd_prepare(a.run, a.collect, a.cases, a.map, a.chunks, a.store)
    elif a.cmd == "from-pools":
        cmd_from_pools(a.run, a.collect, a.dense_only)
    else:
        cmd_analyze(a.run, a.check)
    return 0


if __name__ == "__main__":
    sys.exit(main())
