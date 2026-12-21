#!/usr/bin/env python3
"""Goal 12 step 2b: embedding and reranker models on the diverse benchmark, side indexes only (nothing is written to production).

    prepare  <run> --runb <retrieval run dir> --chunks <chunks.jsonl>   cases, scopes and the chunk index (ids and times, no text)
    embed    --name N --url U [--passage-prefix P --query-prefix Q]     embed the corpus and the questions with a TEI server (side index in --store)
    rank     <run> --name N                                             dense ranking per (case, scope), saved as ids
    rerank   <run> --name N --url U --base B                            rerank the top 12 of ranking B with a TEI reranker
    latency  <run> --name N --url U --kind embed|rerank                 request latency on an otherwise idle machine
    analyze  <run> [--check]                                            tables and paired tests, from the run folder only
"""
from __future__ import annotations

import argparse
import csv
import glob
import gzip
import json
import statistics
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import retrieval_lib as R  # noqa: E402

SCOPES = ("reel", "mixed4", "whole")
STORE_DEFAULT = Path.home() / "tei-side-index"
QUESTIONS = Path(__file__).resolve().parents[1] / "rag" / "datasets" / "rag-diverse-v1.jsonl"


def post(url: str, body: dict, timeout: int = 600, tries: int = 8):
    """POST JSON; a 429 (server busy) is retried with a growing pause, anything else is an error."""
    data = json.dumps(body).encode()
    for k in range(tries):
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or k == tries - 1:
                raise
            time.sleep(1.5 * (k + 1))


def gz_write(path: Path, rows) -> None:
    with gzip.GzipFile(path, "wb", mtime=0) as f:  # fixed mtime: the same content gives the same bytes
        f.write(("\n".join(json.dumps(r, sort_keys=True, separators=(",", ":")) for r in rows) + "\n").encode())


def gz_read(path: Path) -> list[dict]:
    with gzip.open(path, "rt") as f:
        return [json.loads(line) for line in f if line.strip()]


def read_csv(path: Path) -> list[dict]:
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def write_csv(path: Path, rows: list[dict], fields: list[str]) -> None:
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: ("" if r.get(k) is None else (f"{r[k]:.6f}" if isinstance(r[k], float) else r[k])) for k in fields})


# --- prepare ---------------------------------------------------------------------------------------------------

def cmd_prepare(run: Path, runb: Path, chunks_file: Path, store: Path) -> None:
    store.mkdir(parents=True, exist_ok=True)
    chunks = [json.loads(l) for l in open(chunks_file)]
    texts = {c["id"]: c["retrievalText"] for c in chunks}
    json.dump(texts, open(store / "chunk_texts.json", "w"))
    write_csv(run / "chunk_index.csv", [{"id": c["id"], "reelId": c["reelId"], "startTime": None if c["startTime"] is None else float(c["startTime"]), "endTime": None if c["endTime"] is None else float(c["endTime"]), "ordinal": c["ordinal"]} for c in chunks],
              ["id", "reelId", "startTime", "endTime", "ordinal"])
    questions = {json.loads(l)["id"]: json.loads(l) for l in open(QUESTIONS)}
    cases: dict[str, dict] = {}
    mixed: dict[str, set] = {}
    for f in sorted(glob.glob(str(runb / "items" / "*.json"))):
        r = json.load(open(f))["result"]
        cid = r["caseId"]
        cases.setdefault(cid, {"caseId": cid, "video": r["fixtureId"], "goldReel": r["goldReelId"], "startSec": r["gold"]["startSec"], "endSec": r["gold"]["endSec"], "type": r["type"],
                               "language": r["language"], "split": r["datasetSplit"], "durationBand": r["durationBand"]})
        if r["scope"] == "mixed:4":
            mixed[cid] = {c["reelId"] for c in r["candidates"]} | {r["goldReelId"]}
        assert questions[cid]["question"] == r["question"], cid  # the question the saved run used
    rows = sorted(cases.values(), key=lambda c: c["caseId"])
    write_csv(run / "cases.csv", rows, ["caseId", "video", "goldReel", "startSec", "endSec", "type", "language", "split", "durationBand"])
    json.dump({cid: sorted(v) for cid, v in sorted(mixed.items())}, open(run / "mixed_scopes.json", "w"), indent=0)
    json.dump({cid: questions[cid]["question"] for cid in cases}, open(store / "questions.json", "w"))
    sizes = sorted(len(v) for v in mixed.values())
    print(f"{len(rows)} cases, {len({c['video'] for c in rows})} videos, {len(chunks)} chunks of {len({c['reelId'] for c in chunks})} reels; mixed scopes have {sizes[0]}-{sizes[-1]} reels")


# --- embed / rank ----------------------------------------------------------------------------------------------

def tei_embed(url: str, inputs: list[str], batch: int = 8) -> list[list[float]]:
    out: list[list[float]] = []
    for i in range(0, len(inputs), batch):
        out.extend(post(f"{url}/embed", {"inputs": inputs[i:i + batch], "normalize": True, "truncate": True}))
    return out


def cmd_embed(name: str, url: str, store: Path, passage_prefix: str, query_prefix: str) -> None:
    """Embed every chunk and question with one TEI server. Resumable: vectors are appended to a cache file as they come."""
    texts = json.load(open(store / "chunk_texts.json"))
    questions = json.load(open(store / "questions.json"))
    ids = sorted(texts)
    cache = store / f"{name}.chunks.jsonl"
    done: dict[str, list[float]] = {}
    if cache.exists():
        for line in open(cache):
            row = json.loads(line)
            done[row["id"]] = row["v"]
    todo = [i for i in ids if i not in done]
    t0 = time.time()
    step = 8
    with open(cache, "a") as out:
        for k in range(0, len(todo), step):
            part = todo[k:k + step]
            for i, v in zip(part, tei_embed(url, [passage_prefix + texts[i] for i in part], batch=step)):
                out.write(json.dumps({"id": i, "v": v}) + "\n")
            out.flush()
            if (k // step) % 25 == 0:
                print(f"{time.strftime('%H:%M:%S')} {len(done) + k + len(part)}/{len(ids)}", flush=True)
    index_s = time.time() - t0
    t1 = time.time()
    qids = sorted(questions)
    qv = tei_embed(url, [query_prefix + questions[c] for c in qids])
    for line in open(cache):
        row = json.loads(line)
        done[row["id"]] = row["v"]
    json.dump({"ids": ids, "vectors": [done[i] for i in ids]}, open(store / f"{name}.chunks.json", "w"))
    json.dump({"ids": qids, "vectors": qv}, open(store / f"{name}.queries.json", "w"))
    info = json.load(urllib.request.urlopen(f"{url}/info"))
    meta = {"name": name, "chunks": len(ids), "embeddedThisRun": len(todo), "dimensions": len(qv[0]), "indexSeconds": round(index_s, 1),
            "chunksPerSecond": round(len(todo) / index_s, 2) if todo and index_s else None, "querySeconds": round(time.time() - t1, 1),
            "passagePrefix": passage_prefix, "queryPrefix": query_prefix, "tei": info, "vectorBytes": len(ids) * len(qv[0]) * 4}
    json.dump(meta, open(store / f"{name}.meta.json", "w"), indent=1)
    print(json.dumps({k: v for k, v in meta.items() if k != "tei"}))


def cmd_rank(run: Path, name: str, store: Path, runb: Path | None) -> None:
    cases = read_csv(run / "cases.csv")
    index = {r["id"]: r for r in read_csv(run / "chunk_index.csv")}
    mixed = json.load(open(run / "mixed_scopes.json"))
    cv = json.load(open(store / f"{name}.chunks.json"))
    vectors = dict(zip(cv["ids"], cv["vectors"]))
    qv = json.load(open(store / f"{name}.queries.json"))
    queries = dict(zip(qv["ids"], qv["vectors"]))
    by_reel: dict[str, list[str]] = {}
    for i, r in index.items():
        by_reel.setdefault(r["reelId"], []).append(i)
    rows = []
    for c in cases:
        scopes = {"reel": by_reel[c["goldReel"]], "mixed4": [i for reel in mixed[c["caseId"]] for i in by_reel[reel]], "whole": list(index)}
        for scope in SCOPES:
            rows.append({"caseId": c["caseId"], "scope": scope, "ids": R.dense_rank(queries[c["caseId"]], vectors, scopes[scope], limit=100)})
    (run / "rankings").mkdir(exist_ok=True)
    gz_write(run / "rankings" / f"dense_{name}.jsonl.gz", rows)
    print(f"ranked {len(rows)} (case, scope) lists for {name}")
    if runb is not None:  # does the side index rank like the production index did? (reel and mixed:4 only: the whole scope differs by design)
        agree, overlap, n = 0, [], 0
        saved = {}
        for f in glob.glob(str(runb / "items" / "*.json")):
            r = json.load(open(f))["result"]
            if r["scope"] == "whole":
                continue
            vr = sorted((c for c in r["candidates"] if c.get("vectorRank")), key=lambda c: c["vectorRank"])
            saved[(r["caseId"], "reel" if r["scope"] == "reel" else "mixed4")] = [c["id"] for c in vr[:5]]
        mine = {(r["caseId"], r["scope"]): r["ids"] for r in rows}
        for key, top in saved.items():
            if key not in mine or not top:
                continue
            n += 1
            agree += mine[key][0] == top[0]
            overlap.append(len(set(mine[key][:5]) & set(top)) / len(top))
        rep = {"name": name, "pairs": n, "top1Agreement": agree / n, "top5Overlap": statistics.mean(overlap)}
        json.dump(rep, open(run / f"repro_{name}.json", "w"), indent=1)
        print(json.dumps(rep))


# --- rerank / latency ------------------------------------------------------------------------------------------

def cmd_rerank(run: Path, name: str, url: str, base: str, store: Path, text_prefix: str = "") -> None:
    texts = json.load(open(store / "chunk_texts.json"))
    questions = json.load(open(store / "questions.json"))
    dense = gz_read(run / "rankings" / f"dense_{base}.jsonl.gz")
    need: dict[str, set] = {}
    for r in dense:
        need.setdefault(r["caseId"], set()).update(r["ids"][:R.RERANK_TOP])
    scores: dict[str, dict[str, float]] = {}
    t0 = time.time()
    for k, (cid, idset) in enumerate(sorted(need.items())):
        ids = sorted(idset)
        scores[cid] = {}
        for off in range(0, len(ids), 16):  # the server accepts at most 32 texts per request; each pair is scored independently
            part = ids[off:off + 16]
            res = post(f"{url}/rerank", {"query": questions[cid], "texts": [text_prefix + texts[i] for i in part], "raw_scores": False, "truncate": True})
            scores[cid].update({part[x["index"]]: x["score"] for x in res})
        if k % 40 == 0:
            print(f"\r{k}/{len(need)}", end="", file=sys.stderr, flush=True)
    seconds = time.time() - t0
    (run / "rerank_scores").mkdir(exist_ok=True)
    gz_write(run / "rerank_scores" / f"{name}.jsonl.gz", [{"caseId": c, "scores": s} for c, s in sorted(scores.items())])
    out = [{"caseId": r["caseId"], "scope": r["scope"], "ids": R.rerank_head(r["ids"], scores[r["caseId"]])[:30]} for r in dense]
    gz_write(run / "rankings" / f"dense_{base}__{name}.jsonl.gz", out)
    meta = {"name": name, "base": base, "requests": len(need), "texts": sum(len(v) for v in need.values()), "seconds": round(seconds, 1)}
    json.dump(meta, open(run / f"rerank_{name}.meta.json", "w"), indent=1)
    print("\n" + json.dumps(meta))


def cmd_latency(run: Path, name: str, url: str, kind: str, store: Path, query_prefix: str = "") -> None:
    questions = json.load(open(store / "questions.json"))
    texts = json.load(open(store / "chunk_texts.json"))
    qids = sorted(questions)[:105]
    chunk_ids = sorted(texts)[:12]
    times = []
    for i, cid in enumerate(qids):
        t = time.perf_counter()
        if kind == "embed":
            post(f"{url}/embed", {"inputs": [query_prefix + questions[cid]], "normalize": True, "truncate": True})
        else:
            post(f"{url}/rerank", {"query": questions[cid], "texts": [texts[j] for j in chunk_ids], "raw_scores": False, "truncate": True})
        if i >= 5:  # five warm-up requests
            times.append((time.perf_counter() - t) * 1000)
    times.sort()
    q = lambda p: times[min(len(times) - 1, int(p * len(times)))]
    rep = {"name": name, "kind": kind, "requests": len(times), "p50Ms": round(q(0.5), 1), "p95Ms": round(q(0.95), 1), "meanMs": round(statistics.mean(times), 1), "perRequest": "one query" if kind == "embed" else "12 passages"}
    (run / "latency").mkdir(exist_ok=True)
    json.dump(rep, open(run / "latency" / f"{kind}_{name}.json", "w"), indent=1)
    print(json.dumps(rep))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["prepare", "embed", "rank", "rerank", "latency", "analyze"])
    ap.add_argument("run", nargs="?", type=Path)
    ap.add_argument("--runb", type=Path, default=Path("eval/results/retrieval/20261209T091937Z"))
    ap.add_argument("--chunks", type=Path)
    ap.add_argument("--store", type=Path, default=STORE_DEFAULT)
    ap.add_argument("--name")
    ap.add_argument("--url")
    ap.add_argument("--base")
    ap.add_argument("--kind", default="embed")
    ap.add_argument("--passage-prefix", default="")
    ap.add_argument("--query-prefix", default="")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    if a.cmd == "prepare":
        cmd_prepare(a.run, a.runb, a.chunks, a.store)
    elif a.cmd == "embed":
        cmd_embed(a.name, a.url, a.store, a.passage_prefix, a.query_prefix)
    elif a.cmd == "rank":
        cmd_rank(a.run, a.name, a.store, a.runb if a.name == "bge_m3" else None)
    elif a.cmd == "rerank":
        cmd_rerank(a.run, a.name, a.url, a.base, a.store)
    elif a.cmd == "latency":
        cmd_latency(a.run, a.name, a.url, a.kind, a.store, a.query_prefix)
    else:
        from retrieval_analyze import cmd_analyze
        cmd_analyze(a.run, a.check)
