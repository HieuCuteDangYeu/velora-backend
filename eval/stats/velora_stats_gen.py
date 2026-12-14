"""Statistics added for Goal 9B (generation ablation). Standard library only, deterministic given a seed.

    run_variability            run-to-run SD of a mean and per-item SD across repeated runs
    two_level_bootstrap        percentile interval that resamples videos, then runs inside each chosen video
    ppi_cluster_bootstrap      prediction-powered difference with a bootstrap that resamples whole videos
    stratified_sample          proportional draw from strata (largest remainder, at least one per stratum), fixed seed

Convention as in velora_stats: a difference is "first minus second" and every interval is a percentile interval.
"""
from __future__ import annotations

import hashlib
import math
import random
from typing import Hashable, Sequence

from velora_stats import DEFAULT_SEED, DEFAULT_RESAMPLES, _quantile


def _mean(xs: Sequence[float]) -> float:
    return math.fsum(xs) / len(xs)


def _sd(xs: Sequence[float]) -> float:
    """Sample standard deviation (n - 1); 0.0 for a single value."""
    if len(xs) < 2:
        return 0.0
    m = _mean(xs)
    return math.sqrt(math.fsum((x - m) ** 2 for x in xs) / (len(xs) - 1))


def run_variability(matrix: Sequence[Sequence[float]]) -> dict:
    """matrix[r][i] = value of run r on item i (every run scores the same items).
    Returns the mean of each run, the SD of those run means (n - 1), and the SD across runs of each item
    (n - 1): its mean and its root-mean-square (the pooled within-item SD)."""
    runs = len(matrix)
    if runs < 2:
        raise ValueError("need at least two runs")
    items = len(matrix[0])
    if items == 0 or any(len(row) != items for row in matrix):
        raise ValueError("every run must score the same, non-empty, set of items")
    run_means = [_mean(row) for row in matrix]
    item_sd = [_sd([matrix[r][i] for r in range(runs)]) for i in range(items)]
    return {"runs": runs, "items": items, "run_means": run_means, "mean_of_runs": _mean(run_means), "run_sd_of_mean": _sd(run_means),
            "item_sd": item_sd, "mean_item_sd": _mean(item_sd), "rms_item_sd": math.sqrt(_mean([s * s for s in item_sd]))}


def two_level_bootstrap(
    a: Sequence[Sequence[float]],
    clusters: Sequence[Hashable],
    b: Sequence[Sequence[float]] | None = None,
    *,
    resamples: int = DEFAULT_RESAMPLES,
    seed: int = DEFAULT_SEED,
    alpha: float = 0.05,
) -> dict:
    """Percentile interval for the mean over items of a (or of a - b) that carries two sources of noise.
    a[r][i] = value of run r on item i; clusters[i] = the video of item i (the same items in every run).
    One resample: draw the videos with replacement; then, for each drawn video, draw as many runs as there are
    with replacement and average the video's items over those runs. With b, the runs of b are drawn separately
    from the runs of a (two configurations are replayed independently, run 2 of one is not paired with run 2 of
    the other). The point estimate is the plain mean over all runs and items."""
    runs_a = len(a)
    items = len(clusters)
    if runs_a < 1 or any(len(row) != items for row in a):
        raise ValueError("a must have one row of values per run, one value per item")
    if b is not None and (len(b) < 1 or any(len(row) != items for row in b)):
        raise ValueError("b must have one row of values per run, one value per item")
    order: dict[Hashable, list[int]] = {}
    for i, c in enumerate(clusters):
        order.setdefault(c, []).append(i)
    groups = list(order.values())
    sums_a = [[math.fsum(a[r][i] for i in g) for r in range(runs_a)] for g in groups]
    sums_b = None if b is None else [[math.fsum(b[r][i] for i in g) for r in range(len(b))] for g in groups]
    counts = [len(g) for g in groups]
    rng = random.Random(seed)
    units = len(groups)
    draws = []
    for _ in range(resamples):
        total = 0.0
        n = 0
        for u in rng.choices(range(units), k=units):
            ra = rng.choices(range(runs_a), k=runs_a)
            total += math.fsum(sums_a[u][r] for r in ra) / runs_a
            if sums_b is not None:
                rb = rng.choices(range(len(b)), k=len(b))
                total -= math.fsum(sums_b[u][r] for r in rb) / len(b)
            n += counts[u]
        draws.append(total / n)
    draws.sort()
    est = _mean([_mean(row) for row in a]) - (0.0 if b is None else _mean([_mean(row) for row in b]))
    return {"estimate": est, "lo": _quantile(draws, alpha / 2), "hi": _quantile(draws, 1 - alpha / 2), "units": units, "items": items,
            "runs_a": runs_a, "runs_b": None if b is None else len(b), "resamples": resamples, "seed": seed, "alpha": alpha}


def ppi_cluster_bootstrap(
    f_all: Sequence[float],
    clusters_all: Sequence[Hashable],
    y_labelled: Sequence[float],
    f_labelled: Sequence[float],
    clusters_labelled: Sequence[Hashable],
    *,
    resamples: int = DEFAULT_RESAMPLES,
    seed: int = DEFAULT_SEED,
    alpha: float = 0.05,
) -> dict:
    """Prediction-powered estimate, estimate = mean(f over all items) + mean(Y - f over the labelled items), with a percentile
    interval from resampling whole videos. One resample draws the videos of the population with replacement and takes every
    item and every labelled item of the drawn videos (a video drawn twice counts twice). A resample that draws no labelled
    item has no rectifier and is dropped (counted in `undefined`). Every labelled video must also be in `clusters_all`."""
    if len(f_all) != len(clusters_all) or len(y_labelled) != len(f_labelled) or len(y_labelled) != len(clusters_labelled):
        raise ValueError("lengths do not match")
    if not f_all or not y_labelled:
        raise ValueError("need judge values on the population and at least one labelled item")
    order: dict[Hashable, int] = {}
    for c in clusters_all:
        order.setdefault(c, len(order))
    if any(c not in order for c in clusters_labelled):
        raise ValueError("a labelled item belongs to a video that is not in the population")
    k = len(order)
    f_sum, f_n = [0.0] * k, [0] * k
    r_sum, r_n = [0.0] * k, [0] * k
    for f, c in zip(f_all, clusters_all):
        f_sum[order[c]] += f
        f_n[order[c]] += 1
    for y, f, c in zip(y_labelled, f_labelled, clusters_labelled):
        r_sum[order[c]] += y - f
        r_n[order[c]] += 1
    rng = random.Random(seed)
    draws = []
    undefined = 0
    for _ in range(resamples):
        picks = rng.choices(range(k), k=k)
        nl = sum(r_n[i] for i in picks)
        if nl == 0:
            undefined += 1
            continue
        draws.append(math.fsum(f_sum[i] for i in picks) / sum(f_n[i] for i in picks) + math.fsum(r_sum[i] for i in picks) / nl)
    draws.sort()
    rectifier = _mean([y - f for y, f in zip(y_labelled, f_labelled)])
    est = _mean(f_all) + rectifier
    ok = len(draws) >= 20
    return {"estimate": est, "lo": _quantile(draws, alpha / 2) if ok else None, "hi": _quantile(draws, 1 - alpha / 2) if ok else None,
            "judge_mean_all": _mean(f_all), "rectifier": rectifier, "n_all": len(f_all), "n_labelled": len(y_labelled), "videos": k,
            "labelled_videos": len(set(clusters_labelled)), "resamples": resamples, "undefined": undefined, "seed": seed, "alpha": alpha}


def _hash_key(seed: int, unit: Hashable) -> str:
    return hashlib.sha256(f"{seed}:{unit}".encode()).hexdigest()


def stratified_sample(units: Sequence[Hashable], strata: Sequence[Hashable], total: int, *, seed: int, min_per_stratum: int = 1) -> dict:
    """Draw `total` units, shared out over the strata in proportion to their size (largest remainder, ties by the stratum's
    name), at least `min_per_stratum` from every stratum and never more than it has. Inside a stratum the units are ordered
    by sha256(seed:unit) and the first ones are taken, so the draw is fixed by the seed alone. Returns the chosen units in
    that hash order, the allocation per stratum and the stratum sizes."""
    if len(units) != len(strata) or len(set(units)) != len(units):
        raise ValueError("units must be unique and match their strata")
    size: dict[Hashable, list[Hashable]] = {}
    for u, s in zip(units, strata):
        size.setdefault(s, []).append(u)
    names = sorted(size, key=str)
    if total > len(units) or total < min_per_stratum * len(names):
        raise ValueError("total is smaller than the minimum per stratum, or larger than the number of units")
    seats = {s: min(min_per_stratum, len(size[s])) for s in names}
    left = total - sum(seats.values())
    while left > 0:  # largest remainder on what is still free, capped by stratum size
        free = [s for s in names if seats[s] < len(size[s])]
        mass = sum(len(size[s]) for s in free)
        want = {s: left * len(size[s]) / mass for s in free}
        grant = {s: min(int(math.floor(want[s])), len(size[s]) - seats[s]) for s in free}
        for s in free:
            seats[s] += grant[s]
        left -= sum(grant.values())
        if left > 0:
            rest = [s for s in free if seats[s] < len(size[s])]
            for s in sorted(rest, key=lambda s: (-(want[s] - math.floor(want[s])), str(s)))[:left]:
                seats[s] += 1
                left -= 1
    chosen = {s: sorted(size[s], key=lambda u: _hash_key(seed, u))[:seats[s]] for s in names}
    return {"chosen": chosen, "allocation": seats, "sizes": {s: len(size[s]) for s in names}}
