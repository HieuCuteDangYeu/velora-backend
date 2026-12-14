"""Cluster-aware and small-sample statistics added for Goal 9A. Standard library only, deterministic given a seed.

    cluster_means / cluster_sign_flip_test   video-level (cluster) paired tests
    icc_oneway / design_effect               intraclass correlation (one-way random effects) and effective sample size
    sign_test / per_cluster_direction        how many clusters go which way
    student_t_cdf / student_t_ppf            Student t from the regularized incomplete beta function
    mde_clusters / clusters_needed           minimum detectable effect and the number of clusters for a target effect
    wilcoxon_signed_rank                     exact signed-rank test (average ranks for ties)
    hodges_lehmann / hodges_lehmann_ci       median of Walsh averages, bootstrap interval over pairs
    clopper_pearson_upper / _interval        exact binomial bounds (one- or two-sided)
    ols_fit / theil_sen_fit / cluster_bootstrap_fit   straight-line fits with intervals that resample whole clusters

Convention as in velora_stats: a difference is "first minus second" and every interval is a percentile interval.
"""
from __future__ import annotations

import math
import random
from itertools import product
from typing import Callable, Sequence

from velora_stats import DEFAULT_SEED, _quantile

# ------------------------------------------------------------------ special functions


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for the incomplete beta function (modified Lentz)."""
    tiny = 1e-300
    qab, qap, qam = a + b, a + 1.0, a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    d = tiny if abs(d) < tiny else d
    d = 1.0 / d
    h = d
    for m in range(1, 1000):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        d = tiny if abs(d) < tiny else d
        c = 1.0 + aa / c
        c = tiny if abs(c) < tiny else c
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        d = tiny if abs(d) < tiny else d
        c = 1.0 + aa / c
        c = tiny if abs(c) < tiny else c
        d = 1.0 / d
        de = d * c
        h *= de
        if abs(de - 1.0) < 3e-16:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta function I_x(a, b)."""
    if a <= 0 or b <= 0:
        raise ValueError("a and b must be positive")
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log1p(-x))
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def beta_ppf(q: float, a: float, b: float) -> float:
    """Quantile of the Beta(a, b) distribution by bisection."""
    if not 0.0 <= q <= 1.0:
        raise ValueError("q must lie in [0, 1]")
    lo, hi = 0.0, 1.0
    for _ in range(200):
        mid = (lo + hi) / 2
        if betainc(a, b, mid) < q:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def student_t_cdf(t: float, df: float) -> float:
    if df <= 0:
        raise ValueError("df must be positive")
    tail = 0.5 * betainc(df / 2.0, 0.5, df / (df + t * t))
    return 1.0 - tail if t >= 0 else tail


def student_t_ppf(p: float, df: float) -> float:
    """Quantile of Student's t by bisection (df may be fractional or very large)."""
    if not 0.0 < p < 1.0:
        raise ValueError("p must lie in (0, 1)")
    if p == 0.5:
        return 0.0
    lo, hi = -1e6, 1e6
    for _ in range(300):
        mid = (lo + hi) / 2
        if student_t_cdf(mid, df) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


# ------------------------------------------------------------------ clusters


def _groups(values: Sequence[float], clusters: Sequence[object]) -> dict[object, list[float]]:
    if len(values) != len(clusters):
        raise ValueError("clusters must have one entry per value")
    by: dict[object, list[float]] = {}
    for c, v in zip(clusters, values):
        by.setdefault(c, []).append(v)
    return by


def cluster_means(values: Sequence[float], clusters: Sequence[object]) -> dict[object, float]:
    """Mean of the values inside each cluster, in first-seen order."""
    return {c: math.fsum(v) / len(v) for c, v in _groups(values, clusters).items()}


def cluster_sign_flip_test(
    diffs: Sequence[float],
    clusters: Sequence[object],
    *,
    resamples: int = 10_000,
    seed: int = DEFAULT_SEED,
    weights: str = "observations",
    max_exact_clusters: int = 16,
) -> dict:
    """Two-sided sign-flip permutation test of 'the mean paired difference is 0' that flips whole clusters.

    Each cluster (video) keeps its internal differences and its sign is flipped as a unit, which respects the
    dependence of questions that share a video. weights="observations" tests the pooled mean over questions (the
    difference the tables report); weights="clusters" tests the unweighted mean of the cluster means.
    With at most `max_exact_clusters` non-zero clusters every sign pattern is enumerated (exact p); otherwise the
    p-value is a Monte Carlo estimate (1 + hits) / (1 + resamples).
    """
    if weights not in ("observations", "clusters"):
        raise ValueError("weights must be 'observations' or 'clusters'")
    by = _groups(diffs, clusters)
    units = [math.fsum(v) if weights == "observations" else math.fsum(v) / len(v) for v in by.values()]
    nonzero = [u for u in units if abs(u) > 1e-15]
    k = len(units)
    n_obs = len(diffs)
    observed = abs(math.fsum(nonzero))
    mean_diff = math.fsum(diffs) / n_obs if n_obs else float("nan")
    base = {"clusters": k, "nonzero_clusters": len(nonzero), "n": n_obs, "mean_diff": mean_diff, "weights": weights}
    if not nonzero:
        return {**base, "p": 1.0, "exact": True, "min_p": 1.0}
    tol = 1e-12 * max(1.0, observed)
    if len(nonzero) <= max_exact_clusters:
        total = 2 ** len(nonzero)
        hits = sum(1 for signs in product((1, -1), repeat=len(nonzero)) if abs(math.fsum(s * u for s, u in zip(signs, nonzero))) >= observed - tol)
        return {**base, "p": hits / total, "exact": True, "min_p": 2.0 / total}
    rng = random.Random(seed)
    hits = 0
    for _ in range(resamples):
        if abs(math.fsum(u if rng.random() < 0.5 else -u for u in nonzero)) >= observed - tol:
            hits += 1
    return {**base, "p": (1 + hits) / (1 + resamples), "exact": False, "min_p": 1.0 / (1 + resamples)}


def icc_oneway(values: Sequence[float], clusters: Sequence[object]) -> dict:
    """ICC(1), the one-way random-effects intraclass correlation, from the ANOVA mean squares.

    icc = (MSB - MSW) / (MSB + (n0 - 1) MSW) with n0 the adjusted mean cluster size for unequal clusters.
    Needs at least two clusters and more observations than clusters; otherwise icc is None.
    """
    by = _groups(values, clusters)
    k, n = len(by), len(values)
    out = {"clusters": k, "n": n, "mean_cluster_size": n / k if k else None}
    if k < 2 or n <= k:
        return {**out, "icc": None, "msb": None, "msw": None, "n0": None}
    grand = math.fsum(values) / n
    ssb = math.fsum(len(v) * (math.fsum(v) / len(v) - grand) ** 2 for v in by.values())
    ssw = math.fsum(math.fsum((x - math.fsum(v) / len(v)) ** 2 for x in v) for v in by.values())
    msb, msw = ssb / (k - 1), ssw / (n - k)
    n0 = (n - math.fsum(len(v) ** 2 for v in by.values()) / n) / (k - 1)
    denom = msb + (n0 - 1) * msw
    icc = (msb - msw) / denom if denom > 0 else None
    return {**out, "icc": icc, "msb": msb, "msw": msw, "n0": n0}


def design_effect(icc: float | None, mean_cluster_size: float, n: int) -> dict:
    """Design effect 1 + (m - 1) icc and the effective sample size n / deff. A negative icc is clipped at 0 (deff >= 1)."""
    if icc is None:
        return {"design_effect": None, "effective_n": None, "icc_clipped": None}
    clipped = max(0.0, icc)
    deff = 1.0 + (mean_cluster_size - 1.0) * clipped
    return {"design_effect": deff, "effective_n": n / deff, "icc_clipped": clipped}


def sign_test(n_pos: int, n_neg: int) -> dict:
    """Two-sided exact sign test (binomial, p = 0.5) on the non-tied counts."""
    n = n_pos + n_neg
    if n == 0:
        return {"p": 1.0, "n": 0}
    k = min(n_pos, n_neg)
    tail = math.fsum(math.comb(n, i) for i in range(k + 1)) / 2 ** n
    return {"p": min(1.0, 2 * tail), "n": n}


def per_cluster_direction(a: Sequence[float], b: Sequence[float], clusters: Sequence[object], *, min_n: int = 3, tol: float = 1e-9) -> dict:
    """In how many clusters is configuration a better than, worse than or tied with b (mean over the cluster's items)?

    Only clusters with at least `min_n` items count. Returns the counts, the sign test over the non-tied clusters
    and the per-cluster mean difference (a minus b)."""
    if not (len(a) == len(b) == len(clusters)):
        raise ValueError("a, b and clusters must have the same length")
    diffs = _groups([x - y for x, y in zip(a, b)], clusters)
    per = {c: math.fsum(v) / len(v) for c, v in diffs.items() if len(v) >= min_n}
    better = sum(1 for d in per.values() if d > tol)
    worse = sum(1 for d in per.values() if d < -tol)
    tied = len(per) - better - worse
    return {"clusters_counted": len(per), "clusters_skipped": len(diffs) - len(per), "better": better, "worse": worse, "tied": tied,
            "sign_test_p": sign_test(better, worse)["p"], "per_cluster": per}


# ------------------------------------------------------------------ power


def mde_clusters(sd_between: float, k: int, *, alpha: float = 0.05, power: float = 0.8) -> float:
    """Minimum detectable difference in the mean of k cluster-level paired differences with sd `sd_between`.

    (t_{1-alpha/2, k-1} + t_{power, k-1}) * sd / sqrt(k): the usual two-sided one-sample approximation with the t
    quantiles. It is slightly optimistic against an exact noncentral-t calculation when k is small."""
    if k < 2:
        raise ValueError("need at least 2 clusters")
    df = k - 1
    return (student_t_ppf(1 - alpha / 2, df) + student_t_ppf(power, df)) * sd_between / math.sqrt(k)


def clusters_needed(sd_between: float, target: float, *, alpha: float = 0.05, power: float = 0.8, max_k: int = 100_000) -> int:
    """Smallest number of clusters whose minimum detectable difference is at most `target`."""
    if target <= 0:
        raise ValueError("target must be positive")
    lo, hi = 2, 4
    while hi < max_k and mde_clusters(sd_between, hi, alpha=alpha, power=power) > target:
        lo, hi = hi, hi * 2
    if mde_clusters(sd_between, hi, alpha=alpha, power=power) > target:
        raise ValueError("target not reachable below max_k")
    while lo < hi:
        mid = (lo + hi) // 2
        if mde_clusters(sd_between, mid, alpha=alpha, power=power) <= target:
            hi = mid
        else:
            lo = mid + 1
    return lo


# ------------------------------------------------------------------ paired location


def _average_ranks2(xs: Sequence[float]) -> list[int]:
    """Twice the average (1-based) rank of each value, as integers so ties and sums are exact."""
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    out = [0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        r2 = (i + 1) + (j + 1)  # 2 * mean(rank i+1 .. j+1)
        for t in range(i, j + 1):
            out[order[t]] = r2
        i = j + 1
    return out


def wilcoxon_signed_rank(diffs: Sequence[float], *, max_n: int = 60) -> dict:
    """Two-sided exact Wilcoxon signed-rank test; zero differences are dropped, tied |d| get average ranks.

    The p-value is the exact permutation distribution of the rank sum conditional on the observed ranks (computed
    by dynamic programming over doubled integer ranks), so it is exact even with ties. Returns w_plus, w_minus, n."""
    nz = [d for d in diffs if d != 0]
    n = len(nz)
    base = {"n": len(diffs), "n_nonzero": n, "zeros": len(diffs) - n}
    if n == 0:
        return {**base, "w_plus": 0.0, "w_minus": 0.0, "p": None, "exact": True}
    if n > max_n:
        raise ValueError("too many pairs for the exact routine")
    r2 = _average_ranks2([abs(d) for d in nz])
    total2 = sum(r2)
    obs2 = sum(r for r, d in zip(r2, nz) if d > 0)
    counts = [0] * (total2 + 1)
    counts[0] = 1
    for r in r2:
        for s in range(total2, r - 1, -1):
            counts[s] += counts[s - r]
    dev = abs(2 * obs2 - total2)
    hits = sum(c for s, c in enumerate(counts) if abs(2 * s - total2) >= dev)
    return {**base, "w_plus": obs2 / 2, "w_minus": (total2 - obs2) / 2, "p": hits / 2 ** n, "exact": True}


def _median(xs: list[float]) -> float:
    s = sorted(xs)
    m = len(s)
    return s[m // 2] if m % 2 else (s[m // 2 - 1] + s[m // 2]) / 2


def hodges_lehmann(diffs: Sequence[float]) -> float:
    """Hodges-Lehmann estimate of the shift: the median of all Walsh averages (d_i + d_j) / 2, i <= j."""
    if not diffs:
        raise ValueError("need at least one difference")
    walsh = [(diffs[i] + diffs[j]) / 2 for i in range(len(diffs)) for j in range(i, len(diffs))]
    return _median(walsh)


def hodges_lehmann_ci(diffs: Sequence[float], *, resamples: int = 10_000, seed: int = DEFAULT_SEED, alpha: float = 0.05) -> dict:
    """Percentile bootstrap interval of the Hodges-Lehmann shift, resampling the pairs."""
    est = hodges_lehmann(diffs)
    rng = random.Random(seed)
    n = len(diffs)
    draws = sorted(hodges_lehmann([diffs[i] for i in rng.choices(range(n), k=n)]) for _ in range(resamples))
    return {"estimate": est, "lo": _quantile(draws, alpha / 2), "hi": _quantile(draws, 1 - alpha / 2), "n": n, "resamples": resamples, "seed": seed}


# ------------------------------------------------------------------ exact binomial bounds


def clopper_pearson_upper(k: int, n: int, *, alpha: float = 0.05, one_sided: bool = True) -> float:
    """Exact upper confidence bound for a binomial proportion after k events in n trials.

    one_sided=True gives the 1 - alpha upper bound (the 'rule of three' bound for k = 0: 1 - alpha^(1/n));
    one_sided=False gives the upper end of the two-sided 1 - alpha interval."""
    if not 0 <= k <= n or n <= 0:
        raise ValueError("need 0 <= k <= n and n > 0")
    a = alpha if one_sided else alpha / 2
    if k == n:
        return 1.0
    if k == 0:
        return 1.0 - a ** (1.0 / n)
    return beta_ppf(1.0 - a, k + 1, n - k)


def clopper_pearson_interval(k: int, n: int, *, alpha: float = 0.05) -> dict:
    """Two-sided exact (Clopper-Pearson) interval."""
    lo = 0.0 if k == 0 else beta_ppf(alpha / 2, k, n - k + 1)
    return {"lo": lo, "hi": clopper_pearson_upper(k, n, alpha=alpha, one_sided=False), "k": k, "n": n}


# ------------------------------------------------------------------ straight-line fits


def ols_fit(x: Sequence[float], y: Sequence[float]) -> dict | None:
    """Ordinary least squares y = a + b x. None when x has no spread or fewer than 2 points."""
    n = len(x)
    if n != len(y):
        raise ValueError("x and y must have the same length")
    if n < 2:
        return None
    mx, my = math.fsum(x) / n, math.fsum(y) / n
    sxx = math.fsum((xi - mx) ** 2 for xi in x)
    if sxx == 0:
        return None
    b = math.fsum((xi - mx) * (yi - my) for xi, yi in zip(x, y)) / sxx
    a = my - b * mx
    return {"a": a, "b": b, "r2": _r2(x, y, a, b), "n": n}


def _r2(x: Sequence[float], y: Sequence[float], a: float, b: float) -> float | None:
    my = math.fsum(y) / len(y)
    sst = math.fsum((yi - my) ** 2 for yi in y)
    if sst == 0:
        return None
    return 1.0 - math.fsum((yi - a - b * xi) ** 2 for xi, yi in zip(x, y)) / sst


def theil_sen_fit(x: Sequence[float], y: Sequence[float]) -> dict | None:
    """Theil-Sen line: slope = median of the slopes between all pairs with different x, intercept = median(y - b x).
    r2 is 1 - SSE/SST of that line (it can be lower than the OLS r2 and, in principle, negative)."""
    n = len(x)
    if n != len(y):
        raise ValueError("x and y must have the same length")
    slopes = [(y[j] - y[i]) / (x[j] - x[i]) for i in range(n) for j in range(i + 1, n) if x[j] != x[i]]
    if not slopes:
        return None
    b = _median(slopes)
    a = _median([yi - b * xi for xi, yi in zip(x, y)])
    return {"a": a, "b": b, "r2": _r2(x, y, a, b), "n": n}


def cluster_bootstrap_fit(
    x: Sequence[float],
    y: Sequence[float],
    clusters: Sequence[object],
    fitter: Callable[[Sequence[float], Sequence[float]], dict | None],
    *,
    resamples: int = 10_000,
    seed: int = DEFAULT_SEED,
    alpha: float = 0.05,
) -> dict:
    """Fit `fitter` and give percentile intervals for a, b and r2 by resampling whole clusters (videos) with replacement."""
    if not (len(x) == len(y) == len(clusters)):
        raise ValueError("x, y and clusters must have the same length")
    groups: dict[object, list[int]] = {}
    for i, c in enumerate(clusters):
        groups.setdefault(c, []).append(i)
    members = list(groups.values())
    est = fitter(list(x), list(y))
    if est is None:
        raise ValueError("the fit is undefined on the data")
    rng = random.Random(seed)
    draws: dict[str, list[float]] = {"a": [], "b": [], "r2": []}
    undefined = 0
    for _ in range(resamples):
        idx = [i for g in rng.choices(range(len(members)), k=len(members)) for i in members[g]]
        f = fitter([x[i] for i in idx], [y[i] for i in idx])
        if f is None:
            undefined += 1
            continue
        for key in draws:
            if f[key] is not None:
                draws[key].append(f[key])
    out = {"estimate": est, "clusters": len(members), "resamples": resamples, "seed": seed, "undefined": undefined}
    for key, v in draws.items():
        v.sort()
        out[key + "_lo"] = _quantile(v, alpha / 2) if len(v) >= 20 else None
        out[key + "_hi"] = _quantile(v, 1 - alpha / 2) if len(v) >= 20 else None
    return out
