"""Known-answer tests for velora_stats_gen (Goal 9B)."""
import math
import unittest

import velora_stats as S
import velora_stats_gen as G


class RunVariability(unittest.TestCase):
    def test_hand_computed_matrix(self):
        r = G.run_variability([[1, 2], [3, 2], [5, 2]])
        self.assertEqual(r["run_means"], [1.5, 2.5, 3.5])
        self.assertAlmostEqual(r["run_sd_of_mean"], 1.0)
        self.assertEqual(r["item_sd"], [2.0, 0.0])
        self.assertAlmostEqual(r["mean_item_sd"], 1.0)
        self.assertAlmostEqual(r["rms_item_sd"], math.sqrt(2.0))

    def test_identical_runs_have_no_variability(self):
        r = G.run_variability([[0.2, 0.9, 0.5]] * 3)
        self.assertAlmostEqual(r["run_sd_of_mean"], 0.0, places=12)
        self.assertAlmostEqual(r["mean_item_sd"], 0.0, places=12)

    def test_rejects_one_run_or_ragged_runs(self):
        with self.assertRaises(ValueError):
            G.run_variability([[1, 2]])
        with self.assertRaises(ValueError):
            G.run_variability([[1, 2], [1]])


class TwoLevel(unittest.TestCase):
    def test_constant_values_give_a_point_interval(self):
        r = G.two_level_bootstrap([[0.5] * 6] * 3, list("aabbcc"), resamples=500, seed=1)
        self.assertEqual((r["estimate"], r["lo"], r["hi"]), (0.5, 0.5, 0.5))

    def test_one_video_three_runs_has_the_exact_percentile_ends(self):
        # one video: a resample is the mean of 3 runs drawn with replacement from {0, 10, 20}; P(mean = 0) = P(mean = 20) = 1/27 > 2.5%
        r = G.two_level_bootstrap([[0.0], [10.0], [20.0]], ["v"], resamples=10_000, seed=3)
        self.assertEqual((r["estimate"], r["lo"], r["hi"]), (10.0, 0.0, 20.0))

    def test_no_run_noise_reduces_to_the_video_bootstrap_width(self):
        vals = [0.1, 0.2, 0.9, 0.8, 0.4, 0.5]
        cl = list("aabbcc")
        two = G.two_level_bootstrap([vals] * 3, cl, resamples=10_000, seed=5)
        one = S.paired_bootstrap_ci(vals, [0.0] * 6, clusters=cl, resamples=10_000, seed=5)
        self.assertAlmostEqual(two["estimate"], one["diff"])
        self.assertAlmostEqual(two["lo"], one["lo"], delta=0.03)
        self.assertAlmostEqual(two["hi"], one["hi"], delta=0.03)

    def test_difference_of_two_constant_configs(self):
        r = G.two_level_bootstrap([[0.8] * 4] * 2, list("aabb"), [[0.5] * 4] * 3, resamples=300, seed=2)
        self.assertAlmostEqual(r["estimate"], 0.3)
        self.assertAlmostEqual(r["lo"], 0.3)
        self.assertEqual((r["runs_a"], r["runs_b"]), (2, 3))

    def test_run_noise_widens_the_interval(self):
        cl = list("aabbccdd")
        base = [0.5, 0.6, 0.4, 0.5, 0.6, 0.5, 0.4, 0.6]
        quiet = G.two_level_bootstrap([base] * 3, cl, resamples=4000, seed=7)
        noisy = G.two_level_bootstrap([[x - 0.3 for x in base], base, [x + 0.3 for x in base]], cl, resamples=4000, seed=7)
        self.assertGreater(noisy["hi"] - noisy["lo"], quiet["hi"] - quiet["lo"])


class Ppi(unittest.TestCase):
    def test_point_estimate_by_hand(self):
        # f over 4 items = 1,2,3,4 (mean 2.5); on items 0 and 1 the humans say 2 and 3 (Y - f = 1, 1): 2.5 + 1
        r = G.ppi_cluster_bootstrap([1, 2, 3, 4], list("abcd"), [2, 3], [1, 2], list("ab"), resamples=500, seed=1)
        self.assertAlmostEqual(r["estimate"], 3.5)
        self.assertAlmostEqual(r["rectifier"], 1.0)

    def test_constant_rectifier_on_every_item_equals_the_video_bootstrap_shifted(self):
        f = [0.1, 0.4, 0.9, 0.6, 0.3, 0.7]
        cl = list("aabbcc")
        ppi = G.ppi_cluster_bootstrap(f, cl, [x + 0.5 for x in f], f, cl, resamples=2000, seed=4)
        ref = S.paired_bootstrap_ci(f, [0.0] * 6, clusters=cl, resamples=2000, seed=4)
        self.assertAlmostEqual(ppi["lo"], ref["lo"] + 0.5, places=12)
        self.assertAlmostEqual(ppi["hi"], ref["hi"] + 0.5, places=12)
        self.assertEqual(ppi["undefined"], 0)

    def test_a_resample_without_labelled_videos_is_dropped_and_counted(self):
        r = G.ppi_cluster_bootstrap([1, 2, 3, 4], list("abcd"), [1], [1], ["a"], resamples=2000, seed=1)
        self.assertGreater(r["undefined"], 0)
        self.assertEqual(r["labelled_videos"], 1)

    def test_labelled_video_outside_the_population_is_refused(self):
        with self.assertRaises(ValueError):
            G.ppi_cluster_bootstrap([1, 2], ["a", "b"], [1], [1], ["z"], resamples=10, seed=1)

    def test_shrinks_with_more_labels_than_judge_noise(self):
        # a judge that is exactly right adds no uncertainty beyond the population: the interval equals the plain video bootstrap of f
        f = [0.1, 0.4, 0.9, 0.6, 0.3, 0.7]
        cl = list("aabbcc")
        ppi = G.ppi_cluster_bootstrap(f, cl, f, f, cl, resamples=2000, seed=9)
        ref = S.paired_bootstrap_ci(f, [0.0] * 6, clusters=cl, resamples=2000, seed=9)
        self.assertAlmostEqual(ppi["lo"], ref["lo"], places=12)


class Stratified(unittest.TestCase):
    def test_allocation_is_proportional_by_largest_remainder(self):
        units = [f"u{i}" for i in range(100)]
        strata = ["a"] * 50 + ["b"] * 30 + ["c"] * 20
        r = G.stratified_sample(units, strata, 10, seed=1)
        self.assertEqual(r["allocation"], {"a": 5, "b": 3, "c": 2})
        self.assertEqual(sum(len(v) for v in r["chosen"].values()), 10)

    def test_minimum_per_stratum_and_cap_by_size(self):
        units = ["x1", "x2", "x3", "x4", "x5", "x6", "y1", "z1"]
        strata = ["x"] * 6 + ["y", "z"]
        r = G.stratified_sample(units, strata, 5, seed=2)
        self.assertGreaterEqual(min(r["allocation"].values()), 1)
        self.assertEqual(r["allocation"]["y"], 1)
        self.assertEqual(sum(r["allocation"].values()), 5)
        with self.assertRaises(ValueError):
            G.stratified_sample(units, strata, 2, seed=2)

    def test_fixed_seed_gives_the_same_draw_and_another_seed_a_different_one(self):
        units = [f"u{i}" for i in range(60)]
        strata = ["a", "b"] * 30
        a = G.stratified_sample(units, strata, 12, seed=7)["chosen"]
        self.assertEqual(a, G.stratified_sample(units, strata, 12, seed=7)["chosen"])
        self.assertNotEqual(a, G.stratified_sample(units, strata, 12, seed=8)["chosen"])
        self.assertEqual(len({u for v in a.values() for u in v}), 12)

    def test_the_whole_population_when_total_equals_size(self):
        r = G.stratified_sample(["a", "b", "c"], ["p", "p", "q"], 3, seed=1)
        self.assertEqual(sorted(u for v in r["chosen"].values() for u in v), ["a", "b", "c"])


if __name__ == "__main__":
    unittest.main()
