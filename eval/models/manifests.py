#!/usr/bin/env python3
"""Write manifest.json for the three Goal 12 run folders (exact model IDs, host, quantisation, settings), from files and recorded facts.

    manifests.py answers <run> --arms llama33_70b=<gen>:<score> ...     (reads each generation manifest; the held-out item folders may already be archived: pass --gen-manifest-dir)
    manifests.py retrieval <run>
    manifests.py audit <run>
Facts that cannot be read from a file (host hardware, TEI image digest, Ollama build) are recorded below and were read on 2026-12-17 from the running services.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

LAPTOP = {"cpu": "12th Gen Intel Core i7-12650H (16 threads)", "gpu": "NVIDIA GeForce RTX 3050 Laptop GPU (4 GB)", "os": "Linux 7.0.0-44-generic", "ram_gb": 15}
OLLAMA = {"container": "velora-gemma4", "image": "sha256:46d2fa8707cc254faa5ccdb16ac2b4e6d5cb38cd079035a24174a5141f087297", "ollamaVersion": "0.40.13",
          "OLLAMA_NUM_PARALLEL": 2, "OLLAMA_MAX_LOADED_MODELS": 1, "OLLAMA_KEEP_ALIVE": -1, "model": "gemma4:e2b-it-qat", "digest": "07ea59a474013479", "quantisation": "Q4_0 (quantisation-aware trained)", "parameters": "4.6B"}
TEI = {"image": "ghcr.io/huggingface/text-embeddings-inference:cpu-latest", "digest": "sha256:f0a4bb206b9d4877746b5b9f638e138fe683eeb9787c14d541a12c993b562d86", "version": "1.10.0", "device": "CPU", "dtype": "float32"}
HOSTED = {"@cf/meta/llama-3.3-70b-instruct-fp8-fast": "fp8 (stated in the model ID)", "@cf/meta/llama-4-scout-17b-16e-instruct": "not stated by the host",
          "@cf/openai/gpt-oss-120b": "not stated by the host (MXFP4 weights in the open release)"}


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def write(run: Path, m: dict) -> None:
    (run / "manifest.json").write_text(json.dumps(m, indent=1, sort_keys=True) + "\n")
    print("wrote", run / "manifest.json")


def answers(run: Path, arms: list[str], archive: str | None) -> None:
    out = []
    for spec in arms:
        name, paths = spec.split("=", 1)
        g, s = paths.split(":", 1)
        gm, sm = json.load(open(Path(g) / "manifest.json")), json.load(open(Path(s) / "manifest.json"))
        meta = next(m for m in json.loads((run / "arms.json").read_text()) if m["arm"] == name)
        hosted = meta["hostedModelsSeen"]
        out.append({"arm": name, "answerModel": hosted[0] if hosted else "gemma4:e2b-it-qat (local, Ollama)", "envOverrides": gm["flags"]["envOverrides"],
                    "generation": {"run": Path(g).name, "commit": gm["git"]["commit"], "startedAt": gm["startedAt"], "endedAt": gm["endedAt"], "counts": gm["counts"], "aiServiceBuild": gm["prompts"]["aiServiceBuild"]},
                    "scoring": {"run": Path(s).name, "status": sm.get("status"), "counts": sm.get("counts")},
                    "quantisation": HOSTED.get(hosted[0]) if hosted else OLLAMA["quantisation"]})
    base = json.load(open(Path(arms[0].split("=", 1)[1].split(":", 1)[0]) / "manifest.json"))
    write(run, {"manifestVersion": 1, "goal": "models-answers", "purpose": "answer-model comparison in the fixture replay of Goal 4b: only the model that drafts the answer changes",
                "cases": {"content": 68, "abstention": 24, "total": 92, "dataset": base["dataset"]}, "configs": ["full", "no_sufficiency_check"],
                "arms": out, "judge": {"model": "claude-haiku-4-5-20251001", "version": "v2.4", "temperature": 0, "nuggets": "heldout-68 (frozen, git-ignored)"},
                "settings": {"hostedRoles": "ANSWER", "jsonSchema": True, "retries": base["flags"]["retries"], "timeoutMs": base["flags"]["timeoutMs"], "freezeTag": base["flags"]["freezeTag"],
                             "otherRolesModel": base["models"]["AI_ROUTER_MODEL"], "productionSettingsSha256": base["prompts"]["productionSettingsSha256"]},
                "hosts": {"hosted": "Cloudflare Workers AI (api.cloudflare.com chat/completions, paid account)", "local": {**OLLAMA, "machine": LAPTOP}},
                "pricing": {"page": "https://developers.cloudflare.com/workers-ai/platform/pricing/", "readOn": "2026-12-17", "usdPerMillionTokens(in,out)": {"@cf/meta/llama-3.3-70b-instruct-fp8-fast": [0.293, 2.253],
                            "@cf/meta/llama-4-scout-17b-16e-instruct": [0.270, 0.850], "@cf/openai/gpt-oss-120b": [0.350, 0.750]}, "usdPer1000Neurons": 0.011},
                "notes": ["The 70B arm is a rerun; the 4b run (gen_ablation/20261209T163918Z) and the 9B repeats are the cross-check and noise reference.",
                          "The aiService build differs from 4b's (c75847fc3ea7bef6 against ba0553d1c5226a62): the only source changes in between are the NAIVE_RAG route fix and the KEYWORD_QUERY_MODE flag (default unchanged).",
                          "Arms ran one after another, partly while a CPU embedding job (retrieval supplement) ran on the same machine; latency is indicative.",
                          "Judge scoring stopped twice on the Claude usage limit (Scout: 1 item, Gemma: 2 items, logged as scoring errors) and was resumed with --resume until 184 of 184 were scored; no item was scored twice.",
                          "Overlap with other work on the machine: the Llama 3.3 70B arm ran while the BGE-M3 side index was being built (from about 00:52 UTC, 4 CPUs); the Scout arm while BGE-M3 and then multilingual-e5-large were embedded (3 CPUs); the gpt-oss arm and the first part of the Gemma arm while the bge-reranker ran (3 to 8 CPUs).",
                          "Per-item generation and score files hold held-out text and are archived outside the repository." + (f" Archive: {archive}" if archive else "")]})


def retrieval(run: Path) -> None:
    write(run, {"manifestVersion": 1, "goal": "models-retrieval", "purpose": "embedding and reranker models on the retrieval-ablation run-b protocol, side indexes only",
                "source": {"questions": "eval/rag/datasets/rag-diverse-v1.jsonl (242 questions, 22 videos)", "pools": "eval/results/retrieval/20261209T091937Z (run b: cases, gold intervals, mixed:4 scopes, saved production dense ranking)",
                           "chunks": "all active ReelChunk rows (retrievalText, reelId, start/end) of the live index, 4,625 chunks of 315 reels, read read-only from the homelab index database; text is not stored in the repository"},
                "models": {"bge_m3": {"id": "BAAI/bge-m3", "role": "embedding (production)", "pooling": "cls", "prefixes": None}, "e5_large": {"id": "intfloat/multilingual-e5-large", "role": "embedding", "prefixes": {"passage": "passage: ", "query": "query: "}},
                           "mmarco": {"id": "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1", "role": "reranker (production)"}, "bge_reranker": {"id": "BAAI/bge-reranker-v2-m3", "role": "reranker"}},
                "settings": {"scopes": ["reel", "mixed4", "whole"], "denseCandidates": 100, "rerankTop": 12, "similarity": "cosine on normalised vectors", "relevance": "lenient hit: min(5 s, 30% of gold length) overlap, gold reel",
                             "metrics": ["MRR", "R@5", "top-1 IoU"], "bootstrapResamples": 2000, "seed": 20261217, "signFlipResamples": 10000, "split": "all 242 questions (no model or weight is tuned)",
                             "keywordBranch": "not used: it never fired on these questions (Goal 2b); this deviates from run b's fused ranking and is stated in MODELS.md",
                             "rerankBatching": "16 passages per request (server limit 32); scores are per pair, so batching does not change them"},
                "host": {"machine": LAPTOP, "server": TEI, "cpuLimits": "3 to 4 CPUs per container; the answer-model arms were running concurrently for part of the embedding time"},
                "reproduction": {"file": "repro_bge_m3.json", "meaning": "agreement of the side-index BGE-M3 dense ranking with the production dense ranking saved in run b (reel and mixed:4 scopes)"}})


def audit(run: Path) -> None:
    sources = json.loads((run / "sources.json").read_text())
    write(run, {"manifestVersion": 1, "goal": "models-audit", "purpose": "audit of the development model comparisons (docs/rag-diverse-benchmark-2026-11-19.md): scores only, recomputed with video-level statistics",
                "inputs": {k: {"sha256": v["sha256"], "items": v["items"], "startedAt": v["startedAt"]} for k, v in sorted(sources.items())},
                "note": "per-row files are the git-ignored .benchmarks/*.json of the development runs; rows/*.csv keep scores, ids and the judge name only (no question, answer or evidence text)",
                "settings": {"bootstrapResamples": 2000, "signFlipResamples": 10000, "seed": 20261217, "correctThreshold": 0.7, "halfThreshold": 0.5, "holm": "within each comparison"},
                "noModelCalls": True})


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["answers", "retrieval", "audit"])
    ap.add_argument("run", type=Path)
    ap.add_argument("--arm", action="append", default=[])
    ap.add_argument("--archive")
    a = ap.parse_args()
    answers(a.run, a.arm, a.archive) if a.kind == "answers" else retrieval(a.run) if a.kind == "retrieval" else audit(a.run)
