"""Shared statistics for paper experiments. Standard library only, deterministic given a seed.

    paired_bootstrap_ci      95% CI for the difference of paired means (10,000 resamples, fixed seed)
    paired_permutation_test  sign-flip test for paired continuous scores
    mcnemar_test             paired yes/no outcomes (hit/miss, correct/wrong)
    holm_correction          adjusted p-values for many comparisons
    wilson_interval          interval for a proportion
    format_ci                "0.864 [0.84, 0.88]" for tables
    cohen_kappa              chance-corrected agreement of two raters on the same items
    weighted_kappa           the same for ordered labels (linear or quadratic weights)
    cluster_bootstrap_stat   percentile CI of any statistic, resampling whole clusters (for example cases)
    ppi_mean                 prediction-powered inference: a judge's mean on many items, corrected by humans on a few
    spearman_rho             rank correlation (average ranks for ties)
    kendall_tau_b            rank agreement of two orderings, ties handled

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


def weighted_kappa(a: Sequence, b: Sequence, levels: Sequence, *, weights: str = "linear") -> dict:
    """Weighted Cohen's kappa for ordered labels. `levels` lists the labels from lowest to highest.
    Disagreement weight of two labels i, j (positions 0..k-1): |i-j|/(k-1) (linear) or its square (quadratic).
    kappa = 1 - sum(w * observed) / sum(w * expected); None when the expected disagreement is 0
    (both raters used one and the same label throughout)."""
    _check_paired(a, b)
    if weights not in ("linear", "quadratic"):
        raise ValueError("weights must be 'linear' or 'quadratic'")
    k = len(levels)
    pos = {label: i for i, label in enumerate(levels)}
    if any(x not in pos for x in a) or any(y not in pos for y in b):
        raise ValueError("a label is not in `levels`")
    n = len(a)

    def w(i: int, j: int) -> float:
        d = abs(i - j) / (k - 1) if k > 1 else 0.0
        return d if weights == "linear" else d * d

    obs = math.fsum(w(pos[x], pos[y]) for x, y in zip(a, b)) / n
    pa = [sum(1 for x in a if pos[x] == i) / n for i in range(k)]
    pb = [sum(1 for y in b if pos[y] == i) / n for i in range(k)]
    exp = math.fsum(w(i, j) * pa[i] * pb[j] for i in range(k) for j in range(k))
    kappa = None if math.isclose(exp, 0.0, abs_tol=1e-15) else 1.0 - obs / exp
    return {"kappa": kappa, "observed_disagreement": obs, "expected_disagreement": exp, "n": n, "weights": weights}


def cluster_bootstrap_stat(
    rows: Sequence[object],
    clusters: Sequence[object],
    statistic,
    *,
    resamples: int = 2_000,
    seed: int = DEFAULT_SEED,
    alpha: float = 0.05,
) -> dict:
    """Percentile bootstrap CI of `statistic(list_of_rows)` resampling whole clusters with replacement.
    `statistic` may return None (undefined on a resample, for example kappa when one label is used): those resamples are
    dropped and counted in `undefined`. Returns {"estimate", "lo", "hi", "units", "resamples", "undefined", ...};
    lo and hi are None when fewer than 20 resamples are defined."""
    if len(rows) != len(clusters):
        raise ValueError("clusters must have one entry per row")
    if not rows:
        raise ValueError("need at least one row")
    by: dict[object, list[object]] = {}
    for c, r in zip(clusters, rows):
        by.setdefault(c, []).append(r)
    groups = list(by.values())
    rng = random.Random(seed)
    draws: list[float] = []
    undefined = 0
    for _ in range(resamples):
        picked: list[object] = []
        for i in rng.choices(range(len(groups)), k=len(groups)):
            picked.extend(groups[i])
        v = statistic(picked)
        if v is None or (isinstance(v, float) and math.isnan(v)):
            undefined += 1
        else:
            draws.append(v)
    draws.sort()
    est = statistic(list(rows))
    ok = len(draws) >= 20
    return {"estimate": est, "lo": _quantile(draws, alpha / 2) if ok else None, "hi": _quantile(draws, 1 - alpha / 2) if ok else None,
            "units": len(groups), "resamples": resamples, "undefined": undefined, "seed": seed, "alpha": alpha}


def ppi_mean(f_all: Sequence[float], y_labelled: Sequence[float], f_labelled: Sequence[float], *, alpha: float = 0.05) -> dict:
    """Prediction-powered estimate of the mean of Y (the human value) over all items, from a judge's value f on every item
    and human values Y on a labelled subset (Angelopoulos et al., 2023, the mean-estimation case):
        estimate = mean(f over all N items) + mean(Y - f over the n labelled items)
        se       = sqrt( var(f over N)/N + var(Y - f over n)/n )   (sample variances)
        CI       = estimate +/- z * se, z = normal quantile.
    The labelled items are a subset of the N items, which makes the interval slightly conservative.
    For a difference between two configurations pass the per-item differences of f and of Y."""
    _check_paired(y_labelled, f_labelled)
    big_n, n = len(f_all), len(y_labelled)
    if big_n < 2 or n < 2:
        raise ValueError("need at least two items with a judge value and two labelled items")

    def var(xs: Sequence[float]) -> float:
        m = _mean(xs)
        return math.fsum((x - m) ** 2 for x in xs) / (len(xs) - 1)

    resid = [y - f for y, f in zip(y_labelled, f_labelled)]
    rectifier = _mean(resid)
    est = _mean(f_all) + rectifier
    se = math.sqrt(var(f_all) / big_n + var(resid) / n)
    z = NormalDist().inv_cdf(1 - alpha / 2)
    return {"estimate": est, "se": se, "lo": est - z * se, "hi": est + z * se, "judge_mean_all": _mean(f_all), "rectifier": rectifier,
            "n_all": big_n, "n_labelled": n, "alpha": alpha}


def _average_ranks(xs: Sequence[float]) -> list[float]:
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    ranks = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for t in range(i, j + 1):
            ranks[order[t]] = (i + j) / 2 + 1
        i = j + 1
    return ranks


def spearman_rho(x: Sequence[float], y: Sequence[float]) -> float | None:
    """Pearson correlation of the average ranks; None when either side is constant."""
    _check_paired(x, y)
    rx, ry = _average_ranks(x), _average_ranks(y)
    mx, my = _mean(rx), _mean(ry)
    sxx = math.fsum((a - mx) ** 2 for a in rx)
    syy = math.fsum((b - my) ** 2 for b in ry)
    if sxx == 0 or syy == 0:
        return None
    return math.fsum((a - mx) * (b - my) for a, b in zip(rx, ry)) / math.sqrt(sxx * syy)


def kendall_tau_b(x: Sequence[float], y: Sequence[float]) -> dict:
    """Kendall's tau-b: (concordant - discordant) / sqrt((pairs - ties in x) * (pairs - ties in y)); None when undefined."""
    _check_paired(x, y)
    n = len(x)
    conc = disc = tie_x = tie_y = 0
    for i in range(n):
        for j in range(i + 1, n):
            dx, dy = x[i] - x[j], y[i] - y[j]
            if dx == 0 and dy == 0:
                continue
            if dx == 0:
                tie_x += 1
            elif dy == 0:
                tie_y += 1
            elif (dx > 0) == (dy > 0):
                conc += 1
            else:
                disc += 1
    denom = math.sqrt((conc + disc + tie_x) * (conc + disc + tie_y))
    return {"tau": None if denom == 0 else (conc - disc) / denom, "concordant": conc, "discordant": disc, "n": n}
