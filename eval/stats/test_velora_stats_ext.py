"""Known-answer tests for velora_stats_ext. Expected values are derived by hand, from published tables or from the defining property of the quantity (noted per test)."""
import math
import unittest

from velora_stats import paired_permutation_test
from velora_stats_ext import (
    beta_ppf,
    betainc,
    cluster_bootstrap_fit,
    cluster_means,
    cluster_sign_flip_test,
    clopper_pearson_interval,
    clopper_pearson_upper,
    clusters_needed,
    design_effect,
    hodges_lehmann,
    hodges_lehmann_ci,
    icc_oneway,
    mde_clusters,
    ols_fit,
    per_cluster_direction,
    sign_test,
    student_t_cdf,
    student_t_ppf,
    theil_sen_fit,
    wilcoxon_signed_rank,
)


class SpecialFunctions(unittest.TestCase):
    def test_incomplete_beta_for_integer_parameters_is_a_binomial_tail(self):
        # I_x(a, b) = P(Bin(a + b - 1, x) >= a)
        self.assertAlmostEqual(betainc(1, 1, 0.3), 0.3, places=12)
        self.assertAlmostEqual(betainc(1, 3, 0.2), 1 - 0.8 ** 3, places=12)
        self.assertAlmostEqual(betainc(2, 2, 0.5), 0.5, places=12)
        self.assertAlmostEqual(betainc(2, 3, 0.4), 6 * 0.4 ** 2 * 0.6 ** 2 + 4 * 0.4 ** 3 * 0.6 + 0.4 ** 4, places=12)
        self.assertAlmostEqual(betainc(0.5, 0.5, 0.5), 0.5, places=12)

    def test_beta_ppf_inverts_the_cdf(self):
        for q in (0.025, 0.5, 0.95):
            self.assertAlmostEqual(betainc(3.5, 7.0, beta_ppf(q, 3.5, 7.0)), q, places=9)

    def test_student_t_closed_forms(self):
        self.assertAlmostEqual(student_t_cdf(1.0, 1), 0.75, places=10)  # Cauchy
        self.assertAlmostEqual(student_t_cdf(1.0, 2), 0.5 + 1 / (2 * math.sqrt(3)), places=10)
        self.assertAlmostEqual(student_t_cdf(-1.0, 2) + student_t_cdf(1.0, 2), 1.0, places=12)

    def test_student_t_quantiles_match_published_tables(self):
        for p, df, want in ((0.975, 1, 12.7062), (0.975, 2, 4.3027), (0.975, 8, 2.3060), (0.975, 21, 2.0796), (0.80, 8, 0.8889)):
            self.assertAlmostEqual(student_t_ppf(p, df), want, delta=6e-4)
        self.assertAlmostEqual(student_t_ppf(0.975, 1_000_000), 1.95996, delta=1e-4)


class ClusterSignFlip(unittest.TestCase):
    def test_all_clusters_positive_gives_the_smallest_possible_p(self):
        r = cluster_sign_flip_test([1.0] * 5, list("abcde"))
        self.assertEqual(r["p"], 2 / 32)
        self.assertTrue(r["exact"])
        self.assertEqual(r["min_p"], 2 / 32)

    def test_mixed_clusters_by_hand(self):
        # unit sums 3, 1, -1: of the 8 sign patterns |+-3 +-1 +-1| is >= 3 in 6
        r = cluster_sign_flip_test([3.0, 1.0, -1.0], ["a", "b", "c"])
        self.assertEqual(r["p"], 6 / 8)

    def test_flipping_whole_clusters_is_less_powerful_than_flipping_questions(self):
        diffs, clusters = [1.0, 1.0, 1.0, 1.0], ["a", "a", "b", "b"]
        self.assertEqual(cluster_sign_flip_test(diffs, clusters)["p"], 2 / 4)
        self.assertEqual(paired_permutation_test(diffs, [0.0] * 4)["p"], 2 / 16)

    def test_cluster_weights_change_the_unit_but_not_all_positive_p(self):
        r = cluster_sign_flip_test([1.0, 1.0, 5.0, 5.0, 5.0], ["a", "a", "b", "b", "b"], weights="clusters")
        self.assertEqual(r["p"], 2 / 4)
        self.assertEqual(r["weights"], "clusters")

    def test_zero_differences_give_p_one(self):
        r = cluster_sign_flip_test([0.0, 0.0, 0.0], ["a", "b", "c"])
        self.assertEqual(r["p"], 1.0)

    def test_monte_carlo_when_many_clusters_is_never_zero_and_deterministic(self):
        diffs, clusters = [1.0] * 20, list(range(20))
        r = cluster_sign_flip_test(diffs, clusters, resamples=10_000, seed=7)
        self.assertFalse(r["exact"])
        self.assertEqual(r["p"], 1 / 10_001)
        self.assertEqual(r, cluster_sign_flip_test(diffs, clusters, resamples=10_000, seed=7))

    def test_cluster_means(self):
        self.assertEqual(cluster_means([1, 3, 10], ["a", "a", "b"]), {"a": 2.0, "b": 10.0})

    def test_length_mismatch_is_rejected(self):
        with self.assertRaises(ValueError):
            cluster_sign_flip_test([1.0], ["a", "b"])


class Icc(unittest.TestCase):
    def test_identical_values_inside_clusters_give_icc_one(self):
        r = icc_oneway([1, 1, 1, 2, 2, 2, 3, 3, 3], list("aaabbbccc"))
        self.assertAlmostEqual(r["icc"], 1.0, places=12)
        self.assertEqual(r["mean_cluster_size"], 3)

    def test_two_cluster_example_by_hand(self):
        # means 10 and 5, MSB = 37.5, MSW = 4/4 = 1, n0 = 3: icc = 36.5 / 39.5
        r = icc_oneway([9, 10, 11, 4, 5, 6], list("aaabbb"))
        self.assertAlmostEqual(r["msb"], 37.5)
        self.assertAlmostEqual(r["msw"], 1.0)
        self.assertAlmostEqual(r["icc"], 36.5 / 39.5, places=12)

    def test_equal_cluster_means_give_the_lower_bound_minus_one_over_m_minus_one(self):
        r = icc_oneway([1, 3, 1, 3], list("aabb"))
        self.assertAlmostEqual(r["icc"], -1.0, places=12)

    def test_undefined_without_replication(self):
        self.assertIsNone(icc_oneway([1, 2, 3], list("abc"))["icc"])
        self.assertIsNone(icc_oneway([1, 2, 3], list("aaa"))["icc"])

    def test_design_effect_and_effective_n(self):
        d = design_effect(36.5 / 39.5, 3.0, 6)
        self.assertAlmostEqual(d["design_effect"], 1 + 2 * 36.5 / 39.5, places=12)
        self.assertAlmostEqual(d["effective_n"], 6 / (1 + 2 * 36.5 / 39.5), places=12)
        full = design_effect(1.0, 3.0, 9)
        self.assertEqual((full["design_effect"], full["effective_n"]), (3.0, 3.0))
        neg = design_effect(-1.0, 2.0, 4)
        self.assertEqual((neg["design_effect"], neg["effective_n"]), (1.0, 4.0))
        self.assertIsNone(design_effect(None, 3.0, 6)["design_effect"])


class Direction(unittest.TestCase):
    def test_sign_test_by_hand(self):
        self.assertEqual(sign_test(5, 0)["p"], 2 / 32)
        self.assertEqual(sign_test(9, 0)["p"], 2 / 512)
        self.assertEqual(sign_test(3, 3)["p"], 1.0)
        self.assertEqual(sign_test(2, 8)["p"], 2 * (1 + 10 + 45) / 1024)
        self.assertEqual(sign_test(0, 0)["p"], 1.0)

    def test_better_worse_tied_and_small_clusters_are_skipped(self):
        a = [1, 1, 1, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1]
        b = [0, 0, 0, 1, 1, 1, 0.5, 0.5, 0.5, 0, 0]
        r = per_cluster_direction(a, b, ["v1"] * 3 + ["v2"] * 3 + ["v3"] * 3 + ["v4"] * 2)
        self.assertEqual((r["better"], r["worse"], r["tied"], r["clusters_skipped"]), (1, 1, 1, 1))
        self.assertEqual(r["sign_test_p"], 1.0)


class Power(unittest.TestCase):
    def test_mde_for_nine_clusters_uses_the_t_quantiles(self):
        self.assertAlmostEqual(mde_clusters(1.0, 9), (2.3060 + 0.8889) / 3, delta=1e-3)

    def test_mde_approaches_the_normal_formula_for_many_clusters(self):
        self.assertAlmostEqual(mde_clusters(1.0, 10_001), (1.95996 + 0.84162) / 100.0, delta=1e-5)

    def test_clusters_needed_is_the_smallest_k_that_reaches_the_target(self):
        k = clusters_needed(0.2, 0.05)
        self.assertLessEqual(mde_clusters(0.2, k), 0.05)
        self.assertGreater(mde_clusters(0.2, k - 1), 0.05)
        self.assertTrue(125 <= k <= 135)

    def test_mde_scales_with_sd(self):
        self.assertAlmostEqual(mde_clusters(0.3, 22), 3 * mde_clusters(0.1, 22), places=12)


class Wilcoxon(unittest.TestCase):
    def test_hollander_wolfe_depression_data(self):
        # Hollander and Wolfe (1973) table: V = 40, exact one-sided p = 10/512 (R: wilcox.test(paired, alternative = "greater"))
        x = [1.83, 0.50, 1.62, 2.48, 1.68, 1.88, 1.55, 3.06, 1.30]
        y = [0.878, 0.647, 0.598, 2.05, 1.06, 1.29, 1.06, 3.14, 1.29]
        r = wilcoxon_signed_rank([a - b for a, b in zip(x, y)])
        self.assertEqual((r["w_plus"], r["w_minus"]), (40.0, 5.0))
        self.assertAlmostEqual(r["p"], 20 / 512, places=12)

    def test_all_positive_and_zero_handling(self):
        self.assertEqual(wilcoxon_signed_rank([1, 2, 3, 4, 5])["w_plus"], 15.0)
        self.assertEqual(wilcoxon_signed_rank([1, 2, 3, 4, 5])["p"], 2 / 32)
        r = wilcoxon_signed_rank([0, 0, 1, 2, 3])
        self.assertEqual((r["n_nonzero"], r["zeros"], r["p"]), (3, 2, 2 / 8))
        self.assertIsNone(wilcoxon_signed_rank([0, 0])["p"])

    def test_ties_use_average_ranks(self):
        r = wilcoxon_signed_rank([1, -1])
        self.assertEqual(r["w_plus"], 1.5)
        self.assertEqual(r["p"], 1.0)
        r = wilcoxon_signed_rank([1, 1, 1])
        self.assertEqual((r["w_plus"], r["p"]), (6.0, 2 / 8))


class HodgesLehmann(unittest.TestCase):
    def test_median_of_walsh_averages(self):
        self.assertEqual(hodges_lehmann([1, 2, 3]), 2.0)  # 1, 1.5, 2, 2, 2.5, 3
        self.assertEqual(hodges_lehmann([1, 2, 10]), 3.75)  # 1, 1.5, 2, 5.5, 6, 10
        self.assertEqual(hodges_lehmann([4.0]), 4.0)

    def test_constant_shift_has_a_degenerate_interval_and_is_deterministic(self):
        r = hodges_lehmann_ci([2.0] * 4, resamples=500)
        self.assertEqual((r["estimate"], r["lo"], r["hi"]), (2.0, 2.0, 2.0))
        d = [1.0, 2.0, 4.0, 8.0, 3.0]
        self.assertEqual(hodges_lehmann_ci(d, resamples=300, seed=3), hodges_lehmann_ci(d, resamples=300, seed=3))
        r = hodges_lehmann_ci(d, resamples=2000)
        self.assertLessEqual(r["lo"], r["estimate"])
        self.assertLessEqual(r["estimate"], r["hi"])


class ClopperPearson(unittest.TestCase):
    def test_zero_events_has_the_closed_form(self):
        self.assertAlmostEqual(clopper_pearson_upper(0, 20), 1 - 0.05 ** (1 / 20), places=12)
        self.assertAlmostEqual(clopper_pearson_upper(0, 20), 0.139108, places=5)
        self.assertAlmostEqual(clopper_pearson_upper(0, 131), 0.022610, places=5)
        self.assertAlmostEqual(clopper_pearson_upper(0, 10, one_sided=False), 1 - 0.025 ** (1 / 10), places=12)

    def test_upper_bound_solves_the_defining_equation(self):
        # P(X <= k | p = upper) = alpha
        for k, n in ((1, 10), (3, 40), (7, 9)):
            p = clopper_pearson_upper(k, n)
            tail = sum(math.comb(n, i) * p ** i * (1 - p) ** (n - i) for i in range(k + 1))
            self.assertAlmostEqual(tail, 0.05, places=9)

    def test_two_sided_interval_for_one_of_ten(self):
        r = clopper_pearson_interval(1, 10)
        self.assertAlmostEqual(r["lo"], 1 - 0.975 ** (1 / 10), places=9)  # P(X >= 1 | lo) = 0.025
        p = r["hi"]
        self.assertAlmostEqual((1 - p) ** 10 + 10 * p * (1 - p) ** 9, 0.025, places=9)
        self.assertAlmostEqual(r["hi"], 0.4450, delta=5e-4)  # tabulated

    def test_edges(self):
        self.assertEqual(clopper_pearson_upper(5, 5), 1.0)
        self.assertEqual(clopper_pearson_interval(0, 5)["lo"], 0.0)
        with self.assertRaises(ValueError):
            clopper_pearson_upper(6, 5)


class Fits(unittest.TestCase):
    def test_exact_line(self):
        x = [0, 1, 2, 3, 4]
        y = [2 + 3 * v for v in x]
        for fit in (ols_fit(x, y), theil_sen_fit(x, y)):
            self.assertAlmostEqual(fit["a"], 2.0, places=12)
            self.assertAlmostEqual(fit["b"], 3.0, places=12)
            self.assertAlmostEqual(fit["r2"], 1.0, places=12)

    def test_anscombe_set_one(self):
        # Anscombe (1973), set I: y = 3.0001 + 0.5001 x, r^2 = 0.6665
        x = [10, 8, 13, 9, 11, 14, 6, 4, 12, 7, 5]
        y = [8.04, 6.95, 7.58, 8.81, 8.33, 9.96, 7.24, 4.26, 10.84, 4.82, 5.68]
        f = ols_fit(x, y)
        self.assertAlmostEqual(f["a"], 3.0001, delta=5e-3)
        self.assertAlmostEqual(f["b"], 0.5001, delta=5e-3)
        self.assertAlmostEqual(f["r2"], 0.6665, delta=5e-4)

    def test_theil_sen_ignores_one_outlier_that_ruins_ols(self):
        x = [1, 2, 3, 4, 5, 6, 7]
        y = [1, 2, 3, 4, 5, 6, 50]
        ts, ols = theil_sen_fit(x, y), ols_fit(x, y)
        self.assertEqual((ts["a"], ts["b"]), (0.0, 1.0))
        self.assertGreater(ols["b"], 3.0)

    def test_undefined_without_spread(self):
        self.assertIsNone(ols_fit([1, 1, 1], [1, 2, 3]))
        self.assertIsNone(theil_sen_fit([1, 1, 1], [1, 2, 3]))
        self.assertIsNone(ols_fit([1], [1]))

    def test_cluster_bootstrap_of_an_exact_line_is_degenerate(self):
        x = [float(v) for v in range(1, 9)]
        y = [5 + 2 * v for v in x]
        r = cluster_bootstrap_fit(x, y, list(range(8)), ols_fit, resamples=300)
        self.assertAlmostEqual(r["b_lo"], 2.0, places=9)
        self.assertAlmostEqual(r["b_hi"], 2.0, places=9)
        self.assertAlmostEqual(r["a_lo"], 5.0, places=9)

    def test_cluster_bootstrap_keeps_a_cluster_together_and_is_deterministic(self):
        x = [1, 1, 2, 2, 3, 3, 4, 4]
        y = [3.1, 2.9, 5.2, 4.8, 7.3, 6.7, 9.1, 8.9]
        c = ["a", "a", "b", "b", "c", "c", "d", "d"]
        r1 = cluster_bootstrap_fit(x, y, c, theil_sen_fit, resamples=400, seed=5)
        self.assertEqual(r1, cluster_bootstrap_fit(x, y, c, theil_sen_fit, resamples=400, seed=5))
        self.assertEqual(r1["clusters"], 4)
        self.assertLessEqual(r1["b_lo"], r1["estimate"]["b"])
        self.assertGreaterEqual(r1["b_hi"], r1["estimate"]["b"])

    def test_cluster_bootstrap_counts_undefined_resamples(self):
        r = cluster_bootstrap_fit([1, 1, 2, 2], [1, 2, 3, 4], ["a", "a", "b", "b"], ols_fit, resamples=400)
        self.assertGreater(r["undefined"], 0)


if __name__ == "__main__":
    unittest.main()
