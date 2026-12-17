"""Pure functions of the retrieval-model comparison (Goal 12 step 2b): dense ranking inside a scope, reranking of the head,
scoring with the metrics of eval/retrieval_ablation, and the paired tests. Standard library only; no network, no files.

Definitions follow eval/retrieval_ablation/ablation.py: a candidate is relevant when it comes from the gold reel and overlaps the gold
interval by at least min(5 s, 30% of the gold length) (the lenient hit); MRR, Recall@1/5 and top-1 IoU use that rule.
"""
from __future__ import annotations

import math
import operator
import sys
from pathlib import Path
from typing import Iterable, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "retrieval_ablation"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stats"))
import ablation  # noqa: E402
from velora_stats import cluster_bootstrap_stat, holm_correction, mcnemar_test  # noqa: E402
from velora_stats_ext import cluster_sign_flip_test, mde_clusters, cluster_means  # noqa: E402

SEED = 20261217
RESAMPLES = 2_000
RERANK_TOP = ablation.RERANK_TOP  # 12, as in production and in the retrieval ablation


def dot(a: Sequence[float], b: Sequence[float]) -> float:
    return sum(map(operator.mul, a, b))


def normalise(v: Sequence[float]) -> list[float]:
    n = math.sqrt(dot(v, v))
    return [x / n for x in v] if n > 0 else list(v)


def dense_rank(query: Sequence[float], vectors: dict[str, Sequence[float]], scope_ids: Iterable[str], limit: int = 100) -> list[str]:
    """Chunk ids of the scope by cosine similarity to the query (vectors are normalised first), best first; ties broken by id so a rerun is identical."""
    q = normalise(query)
    scored = [(-dot(q, vectors[i]), i) for i in scope_ids]
    scored.sort()
    return [i for _, i in scored[:limit]]


def rerank_head(ranked: Sequence[str], scores: dict[str, float], top: int = RERANK_TOP) -> list[str]:
    """The head (top `top`) reordered by reranker score, stable for equal scores; the tail keeps its order. A missing score is an error."""
    head, tail = list(ranked[:top]), list(ranked[top:])
    missing = [i for i in head if i not in scores]
    if missing:
        raise KeyError(f"no rerank score for {len(missing)} chunk(s): {missing[:3]}")
    order = sorted(range(len(head)), key=lambda k: (-scores[head[k]], k))
    return [head[k] for k in order] + tail


def score_case(ranked_ids: Sequence[str], chunks: dict[str, dict], gold: dict, gold_reel: str, scope_ids: Iterable[str]) -> dict:
    """Metrics of one ranking. `chunks` maps id -> {reelId, startTime, endTime}."""
    cands = [{"id": i, **chunks[i]} for i in ranked_ids]
    pool = [{"id": i, **chunks[i]} for i in scope_ids]
    return ablation.score_ranking(cands, gold, gold_reel, ablation.relevant_in_pool(pool, gold, gold_reel))


# --- statistics over cases ----------------------------------------------------------------------------------------

def _mean(xs):
    return math.fsum(xs) / len(xs)


def summarise(values: Sequence[float], videos: Sequence[str]) -> dict:
    b = cluster_bootstrap_stat(list(values), list(videos), _mean, resamples=RESAMPLES, seed=SEED)
    return {"n": len(values), "videos": b["units"], "mean": b["estimate"], "lo": b["lo"], "hi": b["hi"]}


def paired_test(a: Sequence[float], b: Sequence[float], videos: Sequence[str], *, binary: bool = False) -> dict:
    """a minus b over the same cases: mean difference, video-level bootstrap interval, video-level sign-flip p, and for 0/1 outcomes McNemar (cases as units)."""
    diffs = [x - y for x, y in zip(a, b)]
    boot = cluster_bootstrap_stat(diffs, list(videos), _mean, resamples=RESAMPLES, seed=SEED)
    flip = cluster_sign_flip_test(diffs, list(videos), resamples=10_000, seed=SEED)
    out = {"n": len(diffs), "videos": boot["units"], "diff": _mean(diffs), "lo": boot["lo"], "hi": boot["hi"], "p_flip": flip["p"], "p_exact": flip["exact"]}
    if binary:
        mc = mcnemar_test([x > 0.5 for x in a], [x > 0.5 for x in b])
        out.update({"a_only": mc["a_only"], "b_only": mc["b_only"], "p_mcnemar": mc["p"]})
    # minimum detectable difference at 80% power from the spread of the per-video mean differences
    by = cluster_means(diffs, list(videos))
    vals = list(by.values())
    if len(vals) > 2:
        m = _mean(vals)
        sd = math.sqrt(math.fsum((v - m) ** 2 for v in vals) / (len(vals) - 1))
        out["mde"] = mde_clusters(sd, len(vals))
    return out


def holm_in_place(rows: list[dict], key: str = "p_flip", out_key: str = "p_holm") -> None:
    ps = [r[key] for r in rows]
    for r, p in zip(rows, holm_correction(ps)["adjusted"] if ps else []):
        r[out_key] = p
