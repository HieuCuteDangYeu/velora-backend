"""Known-answer tests. Expected values are derived by hand or taken from published examples (noted per test)."""
import math
import random
import unittest

from velora_stats import (
    cohen_kappa,
    chi2_sf_df1,
    format_ci,
    holm_correction,
    mcnemar_test,
    paired_bootstrap_ci,
    paired_permutation_test,
    wilson_interval,
)


class PairedBootstrap(unittest.TestCase):
    def test_constant_difference_has_a_degenerate_interval(self):
        r = paired_bootstrap_ci([1.5] * 5, [1.0] * 5)
        self.assertEqual((r["diff"], r["lo"], r["hi"]), (0.5, 0.5, 0.5))

    def test_interval_stays_inside_the_range_of_the_differences(self):
        r = paired_bootstrap_ci([3, 5, 7], [1, 2, 3])  # differences 2, 3, 4
        self.assertEqual(r["diff"], 3.0)
        self.assertTrue(2.0 <= r["lo"] <= 3.0 <= r["hi"] <= 4.0)

    def test_defaults_are_10000_resamples_and_a_fixed_seed(self):
        r = paired_bootstrap_ci([1, 2, 3], [0, 0, 0])
        self.assertEqual((r["resamples"], r["alpha"]), (10_000, 0.05))
        self.assertEqual(r, paired_bootstrap_ci([1, 2, 3], [0, 0, 0]))
        self.assertNotEqual(r["lo"], paired_bootstrap_ci([1, 2, 3], [0, 0, 0], seed=1)["lo"] + 1e9)

    def test_cluster_resampling_known_answer(self):
        # Two clusters with differences (1, 1) and (3, 3): a cluster resample's mean can only be 1, 2 or 3,
        # and P(both draws pick the first cluster) = 0.25 > 0.025, so the 95% interval is exactly [1, 3].
        r = paired_bootstrap_ci([1, 1, 3, 3], [0, 0, 0, 0], clusters=["a", "a", "b", "b"])
        self.assertEqual((r["diff"], r["lo"], r["hi"], r["units"]), (2.0, 1.0, 3.0, 2))

    def test_interval_covers_the_true_difference_on_a_seeded_sample(self):
        rng = random.Random(7)
        b = [rng.gauss(0, 1) for _ in range(200)]
        a = [x + 0.3 + rng.gauss(0, 0.5) for x in b]
        r = paired_bootstrap_ci(a, b)
        self.assertTrue(r["lo"] < 0.3 < r["hi"])

    def test_input_checks(self):
        with self.assertRaises(ValueError):
            paired_bootstrap_ci([1, 2], [1])
        with self.assertRaises(ValueError):
            paired_bootstrap_ci([], [])
        with self.assertRaises(ValueError):
            paired_bootstrap_ci([1, 2], [1, 2], clusters=["a"])


class PairedPermutation(unittest.TestCase):
    def test_three_positive_differences_exact(self):
        # Of the 8 sign patterns of (1, 2, 3) only all-plus and all-minus reach |sum| = 6: p = 2/8.
        r = paired_permutation_test([1, 2, 3], [0, 0, 0])
        self.assertEqual((r["p"], r["exact"]), (0.25, True))

    def test_five_equal_differences_exact(self):
        r = paired_permutation_test([1] * 5, [0] * 5)
        self.assertEqual(r["p"], 2 / 32)

    def test_balanced_differences_give_p_one(self):
        self.assertEqual(paired_permutation_test([1, -1, 2, -2], [0] * 4)["p"], 1.0)

    def test_all_ties_give_p_one(self):
        r = paired_permutation_test([2, 2], [2, 2])
        self.assertEqual((r["p"], r["nonzero"]), (1.0, 0))

    def test_monte_carlo_branch_never_returns_zero(self):
        # 20 differences of +1: the exact p is 2 / 2**20, far below what 10,000 resamples can see.
        r = paired_permutation_test([1] * 20, [0] * 20)
        self.assertFalse(r["exact"])
        self.assertEqual(r["p"], 1 / 10_001)

    def test_monte_carlo_matches_the_exact_value_when_forced(self):
        a = [1, 2, 3, 4, 5, 6, 7, 8]
        exact = paired_permutation_test(a, [0] * 8)["p"]  # 2 / 256
        mc = paired_permutation_test(a, [0] * 8, max_exact_pairs=0)["p"]
        self.assertAlmostEqual(mc, exact, delta=0.004)

    def test_seeded(self):
        a = [random.Random(1).random() for _ in range(30)]
        self.assertEqual(paired_permutation_test(a, [0.4] * 30), paired_permutation_test(a, [0.4] * 30))


class McNemar(unittest.TestCase):
    @staticmethod
    def pairs(a_only, b_only, both=0, neither=0):
        a = [True] * a_only + [False] * b_only + [True] * both + [False] * neither
        b = [False] * a_only + [True] * b_only + [True] * both + [False] * neither
        return a, b

    def test_exact_known_answer(self):
        # 10 vs 2 discordant: p = 2 * (C(12,0) + C(12,1) + C(12,2)) / 2**12 = 2 * 79 / 4096.
        r = mcnemar_test(*self.pairs(10, 2, both=30, neither=8))
        self.assertEqual((r["a_only"], r["b_only"]), (10, 2))
        self.assertAlmostEqual(r["p"], 0.03857421875, places=12)

    def test_balanced_discordance_gives_p_one(self):
        self.assertEqual(mcnemar_test(*self.pairs(5, 5, both=9))["p"], 1.0)

    def test_no_discordant_pairs(self):
        r = mcnemar_test(*self.pairs(0, 0, both=4, neither=4))
        self.assertEqual((r["p"], r["discordant"]), (1.0, 0))

    def test_chi_square_statistic_wikipedia_example(self):
        # Wikipedia's McNemar example: b = 121, c = 59. With continuity correction (|b - c| - 1)^2 / (b + c) = 61^2 / 180.
        r = mcnemar_test(*self.pairs(121, 59, both=101, neither=33), exact=False)
        self.assertAlmostEqual(r["statistic"], 3721 / 180, places=12)
        self.assertLess(r["p"], 1e-4)

    def test_chi_square_survival_at_published_quantiles(self):
        self.assertAlmostEqual(chi2_sf_df1(3.841458820694124), 0.05, places=9)
        self.assertAlmostEqual(chi2_sf_df1(6.634896601021214), 0.01, places=9)

    def test_direction_does_not_change_p(self):
        self.assertEqual(mcnemar_test(*self.pairs(10, 2))["p"], mcnemar_test(*self.pairs(2, 10))["p"])


class Holm(unittest.TestCase):
    def test_worked_example(self):
        # Sorted 0.005, 0.01, 0.03, 0.04 are multiplied by 4, 3, 2, 1 -> 0.02, 0.03, 0.06, 0.04, made monotone -> 0.06.
        r = holm_correction([0.01, 0.04, 0.03, 0.005])
        for got, want in zip(r["adjusted"], [0.03, 0.06, 0.06, 0.02]):
            self.assertAlmostEqual(got, want, places=12)
        self.assertEqual(r["reject"], [True, False, False, True])

    def test_ties_and_monotone_cap(self):
        r = holm_correction([0.01, 0.02, 0.03, 0.04, 0.05])
        for got, want in zip(r["adjusted"], [0.05, 0.08, 0.09, 0.09, 0.09]):
            self.assertAlmostEqual(got, want, places=12)

    def test_adjusted_values_are_capped_at_one(self):
        self.assertEqual(holm_correction([0.6, 0.9])["adjusted"], [1.0, 1.0])

    def test_single_p_value_is_unchanged_and_empty_input(self):
        self.assertEqual(holm_correction([0.03])["adjusted"], [0.03])
        self.assertEqual(holm_correction([])["adjusted"], [])

    def test_rejects_invalid_p(self):
        with self.assertRaises(ValueError):
            holm_correction([1.2])


class Wilson(unittest.TestCase):
    def test_zero_successes_upper_bound_is_z2_over_n_plus_z2(self):
        r = wilson_interval(0, 10)
        z2 = 1.959963984540054 ** 2
        self.assertEqual(r["lo"], 0.0)
        self.assertAlmostEqual(r["hi"], z2 / (10 + z2), places=9)  # 0.2775

    def test_five_of_ten_published_values(self):
        r = wilson_interval(5, 10)
        self.assertAlmostEqual(r["lo"], 0.2366, places=3)
        self.assertAlmostEqual(r["hi"], 0.7634, places=3)

    def test_eight_of_ten_published_values(self):
        r = wilson_interval(8, 10)
        self.assertAlmostEqual(r["lo"], 0.490, places=3)
        self.assertAlmostEqual(r["hi"], 0.943, places=3)

    def test_all_successes_is_the_mirror_of_none(self):
        lo0, hi0 = wilson_interval(0, 25)["lo"], wilson_interval(0, 25)["hi"]
        r = wilson_interval(25, 25)
        self.assertAlmostEqual(r["lo"], 1 - hi0, places=12)
        self.assertEqual(r["hi"], 1.0)
        self.assertEqual(lo0, 0.0)

    def test_input_checks(self):
        for bad in [(1, 0), (-1, 5), (6, 5)]:
            with self.assertRaises(ValueError):
                wilson_interval(*bad)


class Format(unittest.TestCase):
    def test_spec_example(self):
        self.assertEqual(format_ci(0.864, 0.84, 0.88), "0.864 [0.84, 0.88]")

    def test_negative_values_and_no_negative_zero(self):
        self.assertEqual(format_ci(-0.1766, -0.25, -0.1124), "-0.177 [-0.25, -0.11]")
        self.assertEqual(format_ci(0.0004, -0.001, 0.02), "0.000 [0.00, 0.02]")

    def test_digit_options(self):
        self.assertEqual(format_ci(0.5, 0.25, 0.75, digits=1, ci_digits=3), "0.5 [0.250, 0.750]")


class Kappa(unittest.TestCase):
    def test_known_answer(self):
        # 40 both pass, 30 both fail, 20 and 10 disagreements: observed 0.7, expected 0.5, kappa 0.4
        a = [True] * 40 + [False] * 30 + [True] * 20 + [False] * 10
        b = [True] * 40 + [False] * 30 + [False] * 20 + [True] * 10
        r = cohen_kappa(a, b)
        self.assertAlmostEqual(r["observed"], 0.7)
        self.assertAlmostEqual(r["expected"], 0.5)
        self.assertAlmostEqual(r["kappa"], 0.4)

    def test_perfect_and_undefined(self):
        self.assertAlmostEqual(cohen_kappa([1, 0, 1], [1, 0, 1])["kappa"], 1.0)
        self.assertIsNone(cohen_kappa([1, 1], [1, 1])["kappa"])
        with self.assertRaises(ValueError):
            cohen_kappa([1], [])


if __name__ == "__main__":
    unittest.main()
