"""Source registry: the only runs the paper build may read.

`sources.json` lists every allowed run with the sha256 of its whole file tree and the commit that last touched it. A run that has a
`manifest.json` is checked for one; the five that never had one (the 5c streaming runs and the transcription comparison, whose scripts
did not write a manifest) are registered here instead, which is weaker than a manifest written at run time and is said so in the output.

    python3 eval/paper/registry.py --write     (re)create sources.json from the run list below; review the diff
    python3 eval/paper/registry.py --check     fail if a listed run changed, has no manifest and no registry entry, or is missing
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RESULTS = REPO / "eval" / "results"
SOURCES_JSON = Path(__file__).resolve().parent / "sources.json"

# family/run -> role in the paper. Nothing else may be read.
RUNS = {
    "retrieval/20261209T091937Z": "retrieval ablation, run b (main): whole question, any_words keyword mode",
    "retrieval/20261209T090358Z": "retrieval ablation, run a: production planner queries, all_words keyword mode",
    "judge-v2-report/20261209T070528Z": "judge noise, Judge v2 against the old judge",
    "judge-v2-jury/20261208T102413Z": "judge jury, Claude against GPT on the development 100",
    "gen_ablation/20261209T163918Z": "generation ablation on the held-out cases (Goal 4b)",
    "human-calibration/20261217T145746Z": "human calibration, labellers A and B (B labelled the full set)",
    "stats-9b/20261217T145847Z": "Goal 9B item 4: human A against human B agreement (B's export of the full labelling page; the 30 packet items as a subset)",
    "streaming/20261210T025923Z": "streaming freshness before the fix, fault scenarios, HLS seek offsets",
    "streaming/20261211T1015Z-5b": "streaming freshness after the fix (Goal 5b)",
    "streaming/20261212T0924Z-5c-fault": "fault scenarios re-run on the fixed build (Goal 5c)",
    "streaming/20261212T1437Z-5c-groq": "freshness on the fixed build, Groq transcription (Goal 5c)",
    "streaming/20261212T2046Z-5c-cloudflare": "freshness on the fixed build, Cloudflare transcription (Goal 5c)",
    "streaming/20261212T1000Z-5c-transcription": "Groq against Cloudflare on 20 real audio segments",
    "transcription/20261213T0710Z-retrieval": "retrieval and transcript accuracy, Groq index against Cloudflare index",
    "stats-9a/20261214T224126Z": "video-level statistics for retrieval and streaming (Goal 9A): cluster tests, per-video consistency, paired freshness tests, bounds, cost model, power",
    "stats-9b/20261215T025918Z": "video-level and repeated-run statistics for the generation ablation (Goal 9B): cluster tests, PPI with video bootstrap, repeat-run summary, labeller B packet",
    "stats-9b/20261214T232058Z": "Goal 9B repeated replay, run 2 (generation of full, no_sufficiency_check, no_verifier; per-item files archived outside the repository)",
    "stats-9b/20261215T005125Z": "Goal 9B repeated replay, run 3 (generation; per-item files archived outside the repository)",
    "stats-9b/20261215T005154Z": "Goal 9B Judge v2.4 scoring of run 2 (per-item files archived outside the repository)",
    "stats-9b/20261215T021611Z": "Goal 9B Judge v2.4 scoring of run 3 (per-item files archived outside the repository)",
    "hls/20261216T1745Z": "HLS experiments (Goal 11): citation seeking, segment length trade-off and adaptive bitrate quality of experience on copies of the 30 freshness videos; session logs, packaging log, analysis tables, validation on an Android emulator",
    "models/20261217T0030Z": "audit of the development model comparisons (Goal 12): scores-only extracts of the saved development runs, recomputed with video-level statistics",
    "models/20261217T0130Z-retrieval": "embedding and reranker models on the retrieval-ablation protocol, side indexes only (Goal 12)",
    "models/20261217T0430Z-answers": "answer models in the fixture replay: Llama 3.3 70B, Llama 4 Scout, gpt-oss-120b and local Gemma 4 E2B, scores only (Goal 12); per-item files archived outside the repository",
    "retrieval-v3/20261221T1552Z": "Goal 13B: the frozen retrieval ablation (T1 configurations) on the held-out videos: text-free candidate pools, reranker scores and every table",
    "models-v3/20261221T1521Z-retrieval": "Goal 13B: the T13 model rows (multilingual-e5-large, bge-reranker-v2-m3, mMARCO, no reranker) on the held-out videos",
    "generation-v3/20261222T0654Z-analysis": "Goal 13B: generation ablation on the Goal 13A answer cases (five configurations, three replays, Judge v2.4), old 68 reused from Goal 4b",
    "models-v3-answers/20261222T1100Z-analysis": "Goal 13B: T12 answer-model rows (Llama 4 Scout, local Gemma 4 E2B) on the 234 new answer cases, configuration full, Judge v2.4; per-item files archived outside the repository",
    "ux-v3/20261223T1812Z": "Goal 13B: user experience through the public chat endpoint (100 + 20 answerable/unanswerable at concurrency 1, 30 at concurrency 2), Langfuse stage timings, T4 decisions",
    "freshness-v3/20261221T1554Z": "Goal 13B: freshness of the Goal 13A ingestion run by the RQ1 method (OLS and Theil-Sen per video minute, success rates, consistency bounds, T1 target decisions)",
    "dataset-v2/20261221T2100Z-spot-check": "Goal 13A: owner's spot check of 60 retrieval rows, answer-case error from the nugget review, T2 sensitivity design counts (aggregates only)",
}
# repository documents the findings quote (not runs); hashed and pinned the same way
DOCUMENTS = {
    "docs/rag-diverse-benchmark-2026-11-19.md": "the November benchmark document: the 0.78 / 0.91 retrieval figures and the Whisper large-v3 against large-v3-turbo check",
    ".env.example": "default transcription model setting (AI_TRANSCRIPTION_MODEL)",
}
# families whose other runs are reported as "not used" when newer or older ones exist
FAMILIES = sorted({r.split("/")[0] for r in RUNS})


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def tree_hash(run_dir: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    n = 0
    for p in sorted(x for x in run_dir.rglob("*") if x.is_file()):
        h.update(str(p.relative_to(run_dir)).encode() + b"\0" + sha256_file(p).encode() + b"\n")
        n += 1
    return h.hexdigest(), n


def last_commit(path: Path) -> str:
    out = subprocess.run(["git", "log", "-1", "--format=%H", "--", str(path)], cwd=REPO, capture_output=True, text=True)
    return out.stdout.strip()


def build_documents() -> dict:
    out = {}
    for rel, role in DOCUMENTS.items():
        p = REPO / rel
        out[rel] = {"role": role, "sha256": sha256_file(p), "lastCommit": last_commit(p)}
    return out


def build_entries() -> dict:
    entries = {}
    for rel, role in RUNS.items():
        d = RESULTS / rel
        if not d.is_dir():
            raise SystemExit(f"run folder missing: {rel}")
        th, n = tree_hash(d)
        has_manifest = (d / "manifest.json").is_file()
        entries[rel] = {"role": role, "manifest": "manifest.json" if has_manifest else None,
                        "registry_substitute": not has_manifest, "files": n, "treeSha256": th, "lastCommit": last_commit(d)}
    return entries


def load() -> dict:
    return json.loads(SOURCES_JSON.read_text())


def check(entries: dict | None = None) -> list[str]:
    problems: list[str] = []
    reg = load()["runs"]
    if set(reg) != set(RUNS):
        problems.append(f"sources.json runs differ from the run list: {sorted(set(reg) ^ set(RUNS))}")
    for rel, e in reg.items():
        d = RESULTS / rel
        if not d.is_dir():
            problems.append(f"{rel}: folder missing")
            continue
        th, _ = tree_hash(d)
        if th != e["treeSha256"]:
            problems.append(f"{rel}: files changed since the registry was written (tree hash differs)")
        has = (d / "manifest.json").is_file()
        if not has and not e.get("registry_substitute"):
            problems.append(f"{rel}: no manifest.json and no registry substitute")
        if has and e.get("registry_substitute"):
            problems.append(f"{rel}: now has a manifest.json; rewrite the registry entry")
    docs = load().get("documents", {})
    if set(docs) != set(DOCUMENTS):
        problems.append("sources.json documents differ from the document list")
    for rel, e in docs.items():
        p = REPO / rel
        if not p.is_file() or sha256_file(p) != e["sha256"]:
            problems.append(f"{rel}: document changed or missing since the registry was written")
    return problems


def unused_runs() -> dict[str, list[str]]:
    """Runs that exist in the same families but are not on the list, newest first (informational; never read)."""
    out: dict[str, list[str]] = {}
    for fam in FAMILIES:
        d = RESULTS / fam
        if not d.is_dir():
            continue
        others = sorted((p.name for p in d.iterdir() if p.is_dir() and f"{fam}/{p.name}" not in RUNS), reverse=True)
        if others:
            out[fam] = others
    return out


if __name__ == "__main__":
    if "--write" in sys.argv:
        data = {"note": "Allowed source runs. Written by registry.py --write; the build refuses anything not listed or changed.",
                "runs": build_entries(), "documents": build_documents()}
        SOURCES_JSON.write_text(json.dumps(data, indent=2) + "\n")
        print(f"wrote {SOURCES_JSON.relative_to(REPO)}: {len(data['runs'])} runs")
    elif "--check" in sys.argv:
        probs = check()
        print("\n".join(probs) if probs else "registry ok")
        sys.exit(1 if probs else 0)
    else:
        print(__doc__)
