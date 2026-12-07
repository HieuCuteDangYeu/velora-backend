"""Shared statistics for paper experiments. Standard library only, deterministic given a seed.

    paired_bootstrap_ci      95% CI for the difference of paired means (10,000 resamples, fixed seed)
    paired_permutation_test  sign-flip test for paired continuous scores
    mcnemar_test             paired yes/no outcomes (hit/miss, correct/wrong)
    holm_correction          adjusted p-values for many comparisons
    wilson_interval          interval for a proportion
    format_ci                "0.864 [0.84, 0.88]" for tables
    cohen_kappa              chance-corrected agreement of two raters on the same items

Convention: "a" and "b" are the SAME items scored under two configurations, in the same order;
every effect is a minus b. Resamples are over items, or over `clusters` (for example videos)
when the items inside a cluster are not independent.
"""
from __future__ import annotations

import math
import random
from itertools import product
from statistics import NormalDist
from typing import Sequence

DEFAULT_SEED = 20261207
DEFAULT_RESAMPLES = 10_000


def _check_paired(a: Sequence[float], b: Sequence[float]) -> None:
    if len(a) != len(b):
        raise ValueError(f"paired samples must have equal length, got {len(a)} and {len(b)}")
    if len(a) == 0:
        raise ValueError("need at least one pair")


def _mean(xs: Sequence[float]) -> float:
    return math.fsum(xs) / len(xs)


def _quantile(sorted_xs: Sequence[float], q: float) -> float:
    """Linear-interpolation quantile (the same definition as numpy's default)."""
    pos = q * (len(sorted_xs) - 1)
    lo, hi = math.floor(pos), math.ceil(pos)
    return sorted_xs[lo] + (sorted_xs[hi] - sorted_xs[lo]) * (pos - lo)


def paired_bootstrap_ci(
    a: Sequence[float],
    b: Sequence[float],
    *,
    resamples: int = DEFAULT_RESAMPLES,
    seed: int = DEFAULT_SEED,
    alpha: float = 0.05,
    clusters: Sequence[object] | None = None,
) -> dict:
    """Percentile bootstrap CI for mean(a - b) over paired items.

    With `clusters`, whole clusters are resampled (the right unit when questions share a video).
    Returns {"diff", "lo", "hi", "n", "units", "resamples", "seed", "alpha"}.
    """
    _check_paired(a, b)
    diffs = [x - y for x, y in zip(a, b)]
    if clusters is None:
        groups = [[d] for d in diffs]
    else:
        if len(clusters) != len(diffs):
            raise ValueError("clusters must have one entry per pair")
        by: dict[object, list[float]] = {}
        for c, d in zip(clusters, diffs):
            by.setdefault(c, []).append(d)
        groups = list(by.values())
    sums = [math.fsum(g) for g in groups]
    counts = [len(g) for g in groups]
    rng = random.Random(seed)
    units = len(groups)
    draws = []
    for _ in range(resamples):
        picks = rng.choices(range(units), k=units)
        draws.append(math.fsum(sums[i] for i in picks) / sum(counts[i] for i in picks))
    draws.sort()
    return {
        "diff": _mean(diffs),
        "lo": _quantile(draws, alpha / 2),
        "hi": _quantile(draws, 1 - alpha / 2),
        "n": len(diffs),
        "units": units,
        "resamples": resamples,
        "seed": seed,
        "alpha": alpha,
    }


def paired_permutation_test(
    a: Sequence[float],
    b: Sequence[float],
    *,
    resamples: int = DEFAULT_RESAMPLES,
    seed: int = DEFAULT_SEED,
    max_exact_pairs: int = 16,
) -> dict:
    """Two-sided sign-flip permutation test of mean(a - b) = 0.

    When at most `max_exact_pairs` differences are non-zero every sign pattern is enumerated and
    the p-value is exact. Otherwise it is a Monte Carlo estimate, (1 + hits) / (1 + resamples),
    which is never exactly zero.
    """
    _check_paired(a, b)
    diffs = [x - y for x, y in zip(a, b)]
    nonzero = [d for d in diffs if d != 0]
    observed = abs(math.fsum(nonzero))
    tol = 1e-12 * max(1.0, observed)
    if not nonzero:
        return {"diff": 0.0, "p": 1.0, "exact": True, "n": len(diffs), "nonzero": 0}
    if len(nonzero) <= max_exact_pairs:
        total = 2 ** len(nonzero)
        hits = sum(1 for signs in product((1, -1), repeat=len(nonzero)) if abs(math.fsum(s * d for s, d in zip(signs, nonzero))) >= observed - tol)
        p, exact = hits / total, True
    else:
        rng = random.Random(seed)
        hits = 0
        for _ in range(resamples):
            if abs(math.fsum(d if rng.random() < 0.5 else -d for d in nonzero)) >= observed - tol:
                hits += 1
        p, exact = (1 + hits) / (1 + resamples), False
    return {"diff": _mean(diffs), "p": p, "exact": exact, "n": len(diffs), "nonzero": len(nonzero)}


def chi2_sf_df1(x: float) -> float:
    """Survival function of the chi-square distribution with 1 degree of freedom."""
    return math.erfc(math.sqrt(x / 2)) if x > 0 else 1.0


def mcnemar_test(a: Sequence[bool], b: Sequence[bool], *, exact: bool = True) -> dict:
    """McNemar test for paired yes/no outcomes of configurations a and b.

    Only discordant pairs matter: `a_only` (a yes, b no) and `b_only` (a no, b yes).
    exact=True is the two-sided exact binomial test (use it unless discordant pairs are many);
    exact=False is the chi-square statistic with continuity correction.
    """
    _check_paired(a, b)
    a_only = sum(1 for x, y in zip(a, b) if x and not y)
    b_only = sum(1 for x, y in zip(a, b) if y and not x)
    n = a_only + b_only
    out = {"a_only": a_only, "b_only": b_only, "discordant": n, "n": len(a), "exact": exact}
    if n == 0:
        return {**out, "p": 1.0, "statistic": 0.0}
    if exact:
        k = min(a_only, b_only)
        tail = math.fsum(math.comb(n, i) for i in range(k + 1)) / 2 ** n
        return {**out, "p": min(1.0, 2 * tail), "statistic": float(k)}
    stat = (abs(a_only - b_only) - 1) ** 2 / n
    return {**out, "p": chi2_sf_df1(stat), "statistic": stat}


def holm_correction(pvalues: Sequence[float], *, alpha: float = 0.05) -> dict:
    """Holm-Bonferroni step-down. Returns adjusted p-values in the input order and reject flags."""
    m = len(pvalues)
    if m == 0:
        return {"adjusted": [], "reject": [], "alpha": alpha}
    if any(not 0.0 <= p <= 1.0 for p in pvalues):
        raise ValueError("p-values must lie in [0, 1]")
    order = sorted(range(m), key=lambda i: pvalues[i])
    adjusted = [0.0] * m
    running = 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (m - rank) * pvalues[i]))
        adjusted[i] = running
    return {"adjusted": adjusted, "reject": [p <= alpha for p in adjusted], "alpha": alpha}


def wilson_interval(successes: int, n: int, *, alpha: float = 0.05) -> dict:
    """Wilson score interval for a proportion (well behaved at 0 and n, unlike the Wald interval)."""
    if n <= 0:
        raise ValueError("n must be positive")
    if not 0 <= successes <= n:
        raise ValueError("successes must be between 0 and n")
    z = NormalDist().inv_cdf(1 - alpha / 2)
    p = successes / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    # The bounds are exactly 0 at 0 successes and exactly 1 at n; the formula leaves ~1e-17 of float noise there.
    lo = 0.0 if successes == 0 else max(0.0, center - half)
    hi = 1.0 if successes == n else min(1.0, center + half)
    return {"p": p, "lo": lo, "hi": hi, "n": n, "alpha": alpha}


def format_ci(value: float, lo: float, hi: float, *, digits: int = 3, ci_digits: int = 2) -> str:
    """'0.864 [0.84, 0.88]': the estimate to `digits` places, the interval to `ci_digits`."""
    def fix(x: float, d: int) -> str:
        s = f"{x:.{d}f}"
        return s[1:] if s.startswith("-") and float(s) == 0 else s  # never print "-0.00"
    return f"{fix(value, digits)} [{fix(lo, ci_digits)}, {fix(hi, ci_digits)}]"


def cohen_kappa(a: Sequence, b: Sequence) -> dict:
    """Cohen's kappa for two raters' labels on the same items. kappa is None when chance agreement is 1
    (both raters used one and the same label throughout), where it is undefined."""
    _check_paired(a, b)
    n = len(a)
    observed = sum(1 for x, y in zip(a, b) if x == y) / n
    expected = sum((sum(1 for x in a if x == label) / n) * (sum(1 for y in b if y == label) / n) for label in set(a) | set(b))
    kappa = None if math.isclose(expected, 1.0) else (observed - expected) / (1.0 - expected)
    return {"kappa": kappa, "observed": observed, "expected": expected, "n": n}
