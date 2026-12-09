"""Retrieval ablation: rank one candidate pool under many configurations and score each ranking.

Pure functions, stdlib only. The collector (collect.cjs) fetches ONE pool of candidates per
(question, scope) with the raw branch scores; every configuration below is a re-ranking of that
pool, so all of them see exactly the same candidates and the live index is queried once.

Definitions
- Relevant candidate: from the gold reel AND overlapping the gold interval by at least
  min(5 s, 30% of the gold length). This is the existing "lenient hit" of eval/rag/diverse-cases-lib.cjs
  (isIntervalHit) and is the relevance rule for every metric here.
- MRR / Recall@k / Hit@k use that relevance. nDCG@10 uses binary gain; the ideal ranking holds
  min(R, 10) relevant items, where R is the number of relevant candidates in the pooled candidates
  of that question and scope (the same pool for every configuration, so nDCG is comparable).
- Temporal grounding looks at the top-1 candidate only: IoU of its [start, end] with the gold
  interval, 0 when it comes from another reel.
"""

from __future__ import annotations

import hashlib
import math
import random
from typing import Iterable, Sequence

SEED = 20261207
# The indexer raises candidateLimit to at least the result limit (100), so each branch returns up to 100.
POOL_PER_BRANCH = 100
RERANK_TOP = 12  # the existing benchmark reranks the top 12
MIN_OVERLAP_SEC = 5.0
MIN_GOLD_SHARE = 0.3
IOU_THRESHOLDS = (0.3, 0.5, 0.7)
BRANCHES = ("vector", "keyword", "tag")
DEFAULT_CONVEX_WEIGHTS = {"vector": 0.6, "keyword": 0.3, "tag": 0.1}

LENGTH_BUCKETS = {
    "under-3min": "<10min",
    "3-10min": "<10min",
    "10-30min": "10-60min",
    "30-60min": "10-60min",
    "60-120min": "60-120min",
}
BUCKET_ORDER = ("<10min", "10-60min", "60-120min")


# ---------------------------------------------------------------- intervals


def overlap_sec(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    return max(0.0, min(a_end, b_end) - max(a_start, b_start))


def _span(candidate: dict) -> tuple[float, float] | None:
    start, end = candidate.get("startTime"), candidate.get("endTime")
    if isinstance(start, (int, float)) and isinstance(end, (int, float)):
        return float(start), float(end)
    return None


def lenient_hit(candidate: dict, gold: dict, gold_reel_id: str) -> bool:
    span = _span(candidate)
    if span is None or candidate.get("reelId") != gold_reel_id:
        return False
    overlap = overlap_sec(span[0], span[1], gold["startSec"], gold["endSec"])
    need = min(MIN_OVERLAP_SEC, MIN_GOLD_SHARE * (gold["endSec"] - gold["startSec"]))
    return overlap > 0 and overlap >= need


def iou(candidate: dict, gold: dict, gold_reel_id: str) -> float:
    span = _span(candidate)
    if span is None or candidate.get("reelId") != gold_reel_id:
        return 0.0
    inter = overlap_sec(span[0], span[1], gold["startSec"], gold["endSec"])
    union = (span[1] - span[0]) + (gold["endSec"] - gold["startSec"]) - inter
    return inter / union if union > 0 else 0.0


# ---------------------------------------------------------------- configurations
# kind "rrf": reciprocal rank fusion over the listed branches. kind "convex": min-max fusion.

CONFIGS: dict[str, dict] = {
    "full": {"kind": "rrf", "k": 60, "branches": BRANCHES, "rerank": True},
    "vector_only": {"kind": "rrf", "k": 60, "branches": ("vector",), "rerank": True},
    "keyword_only": {"kind": "rrf", "k": 60, "branches": ("keyword",), "rerank": True},
    "no_tag_branch": {"kind": "rrf", "k": 60, "branches": ("vector", "keyword"), "rerank": True},
    "no_keyword_branch": {"kind": "rrf", "k": 60, "branches": ("vector", "tag"), "rerank": True},
    "no_reranker": {"kind": "rrf", "k": 60, "branches": BRANCHES, "rerank": False},
    # Production leaves section summaries off (RAG_HIERARCHICAL_RETRIEVAL_ENABLED defaults to false), so the
    # ranking is the full one. It is listed so the table is complete and flagged identical by construction.
    "no_section_summaries": {"kind": "rrf", "k": 60, "branches": BRANCHES, "rerank": True, "identical_to": "full"},
    "rrf_k10": {"kind": "rrf", "k": 10, "branches": BRANCHES, "rerank": True},
    "rrf_k100": {"kind": "rrf", "k": 100, "branches": BRANCHES, "rerank": True},
    "convex_tuned": {"kind": "convex", "weights": None, "branches": BRANCHES, "rerank": True},
}
BASELINE = "full"


def _by_id(candidates: Iterable[dict], key) -> list[dict]:
    # SQL orders ties by the chunk id, ascending.
    return sorted(candidates, key=lambda c: (key(c), str(c["id"])))


def rank_rrf(pool: Sequence[dict], k: int, branches: Sequence[str]) -> list[dict]:
    field = {"vector": "vectorRank", "keyword": "keywordRank", "tag": "tagRank"}

    def score(c: dict) -> float:
        return sum(1.0 / (k + c[field[b]]) for b in branches if c.get(field[b]) is not None)

    scored = [(score(c), c) for c in pool]
    kept = [c for s, c in scored if s > 0]
    scores = {id(c): s for s, c in scored}
    return _by_id(kept, lambda c: -scores[id(c)])


def normalised_weights(weights: dict) -> dict:
    total = sum(weights[b] for b in BRANCHES)
    if total <= 0 or any(weights[b] < 0 for b in BRANCHES):
        raise ValueError("convex weights must be non-negative and not all zero")
    return {b: weights[b] / total for b in BRANCHES}


def _branch_values(pool: Sequence[dict]) -> dict[str, list[float | None]]:
    return {
        "vector": [None if c.get("vectorDistance") is None else 1.0 - c["vectorDistance"] for c in pool],
        "keyword": [c.get("keywordScore") for c in pool],
        "tag": [c.get("tagScore") for c in pool],
    }


def minmax(values: Sequence[float | None]) -> list[float]:
    """Min-max over the values that exist. A branch with one distinct score gives 1 to the rows it returned
    and 0 to the rest, the same rule the SQL uses."""
    present = [v for v in values if v is not None]
    if not present:
        return [0.0] * len(values)
    lo, hi = min(present), max(present)
    out = []
    for v in values:
        if v is None:
            out.append(0.0)
        elif hi == lo:
            out.append(1.0)
        else:
            out.append((v - lo) / (hi - lo))
    return out


def rank_convex(pool: Sequence[dict], weights: dict, normalised: dict[str, list[float]] | None = None) -> list[dict]:
    w = normalised_weights(weights)
    norm = normalised or {b: minmax(v) for b, v in _branch_values(pool).items()}
    scores = [sum(w[b] * norm[b][i] for b in BRANCHES) for i in range(len(pool))]
    order = sorted(range(len(pool)), key=lambda i: (-scores[i], str(pool[i]["id"])))
    return [pool[i] for i in order]


def rank_config(pool: Sequence[dict], spec: dict) -> list[dict]:
    if spec["kind"] == "rrf":
        return rank_rrf(pool, spec["k"], spec["branches"])
    if spec["kind"] == "convex":
        if spec.get("weights") is None:
            raise ValueError("convex config has no weights yet (tune them on the dev videos first)")
        return rank_convex(pool, spec["weights"])
    raise ValueError(f"unknown config kind {spec['kind']!r}")


def top_ids_for_rerank(ranked: Sequence[dict], top: int = RERANK_TOP) -> list[str]:
    return [str(c["id"]) for c in ranked[:top]]


def apply_rerank(ranked: Sequence[dict], scores: dict[str, float], top: int = RERANK_TOP) -> list[dict]:
    """Reorder the head by reranker score (stable), keep the tail. Missing a score is an error, never a guess."""
    head, tail = list(ranked[:top]), list(ranked[top:])
    missing = [str(c["id"]) for c in head if str(c["id"]) not in scores]
    if missing:
        raise KeyError(f"no rerank score for {len(missing)} candidate(s): {missing[:3]}")
    return sorted(head, key=lambda c: -scores[str(c["id"])]) + tail


# ---------------------------------------------------------------- metrics

CUTOFF = 30


def relevant_in_pool(pool: Sequence[dict], gold: dict, gold_reel_id: str) -> int:
    return sum(1 for c in pool if lenient_hit(c, gold, gold_reel_id))


def score_ranking(ranked: Sequence[dict], gold: dict, gold_reel_id: str, pool_relevant: int) -> dict:
    top = list(ranked[:CUTOFF])
    rel = [lenient_hit(c, gold, gold_reel_id) for c in top]
    first = next((i for i, r in enumerate(rel) if r), None)
    dcg = sum(1.0 / math.log2(i + 2) for i, r in enumerate(rel[:10]) if r)
    idcg = sum(1.0 / math.log2(i + 2) for i in range(min(pool_relevant, 10)))
    top1_iou = iou(top[0], gold, gold_reel_id) if top else 0.0
    return {
        "rr": 0.0 if first is None else 1.0 / (first + 1),
        "r1": float(bool(rel[:1] and rel[0])),
        "r5": float(any(rel[:5])),
        "ndcg10": dcg / idcg if idcg > 0 else 0.0,
        "iou": top1_iou,
        **{f"iou_ge_{str(t).replace('.', '')}": float(top1_iou >= t) for t in IOU_THRESHOLDS},
        "hit30": float(any(rel)),
        "pool_has_relevant": float(pool_relevant > 0),
    }


METRICS = ("rr", "r1", "r5", "ndcg10", "hit30")
TEMPORAL = ("iou", "iou_ge_03", "iou_ge_05", "iou_ge_07")


# ---------------------------------------------------------------- what the data can tell apart


def branch_coverage(items: Sequence[dict]) -> dict[str, dict]:
    """Per branch: in how many pools it returned anything, and the most it returned. 0 pools = the branch never fired."""
    out = {}
    for branch, field in (("vector", "vectorRank"), ("keyword", "keywordRank"), ("tag", "tagRank")):
        counts = [sum(1 for c in it["candidates"] if c.get(field) is not None) for it in items]
        out[branch] = {"records_with_candidates": sum(1 for n in counts if n), "records": len(counts), "max_per_record": max(counts, default=0)}
    return out


def uninformative_configs(items: Sequence[dict], configs: dict[str, dict]) -> dict[str, str]:
    """Configurations that cannot say anything against full on this data, found from the pools. -> {name: why}"""
    base = configs[BASELINE]
    out = {}
    fired = [b for b, c in branch_coverage(items).items() if c["records_with_candidates"]]
    only = fired[0] if len(fired) == 1 else None
    for name, spec in configs.items():
        if name == BASELINE or spec.get("identical_to") or spec.get("rerank") != base.get("rerank"):
            continue
        ranked = [(rank_config(it["candidates"], spec), rank_config(it["candidates"], base)) for it in items]
        if all(not mine for mine, _ in ranked):
            out[name] = "returns no candidate for any question"
        elif all([c["id"] for c in mine] == [c["id"] for c in full] for mine, full in ranked):
            out[name] = "ranks every pool exactly like full"
        elif only and (spec["weights"][only] > 0 if spec["kind"] == "convex" else only in spec["branches"]):
            out[name] = f"only the {only} branch returned anything, so it can differ from full only in the order of exact ties"
    return out


# ---------------------------------------------------------------- split and convex tuning


def split_videos(fixture_ids: Iterable[str], *, seed: int = SEED, dev_share: float = 0.6) -> dict[str, list[str]]:
    """Seeded split by video: about dev_share of the videos for tuning, the rest for the test report."""
    ids = sorted(set(fixture_ids))
    if len(ids) < 2:
        raise ValueError("need at least two videos to split")
    random.Random(seed).shuffle(ids)
    n_dev = min(len(ids) - 1, max(1, round(dev_share * len(ids))))
    return {"dev": sorted(ids[:n_dev]), "test": sorted(ids[n_dev:])}


def simplex_grid(step_tenths: int = 1) -> list[dict]:
    """Every weight triple on the 0.1 grid that sums to 1 (integer arithmetic, no float drift)."""
    out = []
    for v in range(0, 11, step_tenths):
        for k in range(0, 11 - v, step_tenths):
            t = 10 - v - k
            if t % step_tenths == 0:
                out.append({"vector": v / 10, "keyword": k / 10, "tag": t / 10})
    return out


def weight_distance(w: dict) -> float:
    return math.dist([w[b] for b in BRANCHES], [DEFAULT_CONVEX_WEIGHTS[b] for b in BRANCHES])


def grid_search_convex(dev_items: Sequence[dict], *, step_tenths: int = 1) -> dict:
    """Mean MRR over the dev questions of every scope, for each weight triple. Best = highest mean MRR,
    ties go to the triple closest to the default weights (zero tag weight first when no tag scores exist), so the choice is deterministic."""
    prepared = []
    for item in dev_items:
        pool = item["candidates"]
        norm = {b: minmax(v) for b, v in _branch_values(pool).items()}
        prepared.append((item, pool, norm))
    rows = []
    for w in simplex_grid(step_tenths):
        by_scope: dict[str, list[float]] = {}
        for item, pool, norm in prepared:
            ranked = rank_convex(pool, w, norm)
            by_scope.setdefault(item["scope"], []).append(
                score_ranking(ranked, item["gold"], item["goldReelId"], relevant_in_pool(pool, item["gold"], item["goldReelId"]))["rr"]
            )
        per_scope = {s: sum(v) / len(v) for s, v in by_scope.items()}
        rows.append({"weights": w, "mrr_by_scope": per_scope, "mrr_mean": sum(per_scope.values()) / len(per_scope)})
    # A tag weight does nothing when no candidate has a tag score; prefer zero there so the chosen weights say what they do.
    tag_active = any(c.get("tagScore") is not None for item in dev_items for c in item["candidates"])
    best = min(
        rows,
        key=lambda r: (-round(r["mrr_mean"], 12), 0.0 if tag_active else r["weights"]["tag"], weight_distance(r["weights"])),
    )
    return {"rows": rows, "best": best, "tag_active": tag_active}


# ---------------------------------------------------------------- items


def item_key(item_id: str) -> str:
    """Same key the Node run harness uses for its item files."""
    return hashlib.sha256(str(item_id).encode()).hexdigest()[:24]


def length_bucket(duration_band: str) -> str:
    return LENGTH_BUCKETS[duration_band]


def evaluate_item(item: dict, config_name: str, spec: dict, rerank_scores: dict[str, float] | None) -> dict | None:
    """Metrics of one configuration on one item, or None when a needed rerank score is not collected yet."""
    pool = item["candidates"]
    ranked = rank_config(pool, spec)
    if spec.get("rerank"):
        try:
            ranked = apply_rerank(ranked, rerank_scores or {})
        except KeyError:
            return None
    return score_ranking(ranked, item["gold"], item["goldReelId"], relevant_in_pool(pool, item["gold"], item["goldReelId"]))
