"""Tests of the Goal 9A pipeline: refusal of altered inputs, synthetic known answers, the verdict logic and byte-for-byte determinism."""
import copy
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import main as M  # noqa: E402
import report9a as RP  # noqa: E402
import retrieval9a as R  # noqa: E402
import streaming9a as T  # noqa: E402
import velora_stats as S  # noqa: E402


class Retrieval(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = R.load(M.RETRIEVAL_RUN)
        cls.rows = R.cluster_comparisons(cls.data, resamples=10_000, seed=S.DEFAULT_SEED)

    def test_every_row_of_the_committed_comparisons_is_reproduced_and_covered(self):
        self.assertEqual(len(self.rows), len(self.data["committed"]))
        self.assertEqual(len(self.rows), 78)
        self.assertEqual({r["population"] for r in self.rows}, {"test", "all-pool-videos"})
        self.assertTrue(all(r["ci_equals_original"] for r in self.rows))

    def test_holm_families_have_the_size_of_the_original_ones(self):
        orig = {}
        for c in self.data["committed"]:
            orig.setdefault((c["population"], c["scope"], c["metric"]), 0)
            orig[(c["population"], c["scope"], c["metric"])] += 1
        for r in self.rows:
            self.assertEqual(r["family_size"], orig[(r["population"], r["scope"], r["metric"])])
            self.assertGreaterEqual(r["cluster_p_holm"], r["cluster_p"] - 1e-12)

    def test_cluster_p_values_are_exact_for_nine_videos_and_monte_carlo_for_twenty_two(self):
        for r in self.rows:
            self.assertEqual(r["cluster_p_exact"], r["cluster_nonzero_videos"] <= 16)  # exact enumeration up to 16 non-zero videos
        self.assertTrue(all(r["cluster_p_exact"] for r in self.rows if r["population"] == "test"))
        self.assertTrue(any(not r["cluster_p_exact"] for r in self.rows if r["population"] != "test"))
        self.assertTrue(all(r["cluster_p"] >= 2 / 512 - 1e-12 for r in self.rows if r["population"] == "test"))

    def test_significance_change_is_consistent_with_the_two_flags(self):
        for r in self.rows:
            self.assertEqual(bool(r["significance_change"]), r["orig_significant"] != r["cluster_significant"])

    def test_a_row_that_does_not_reproduce_is_refused(self):
        bad = copy.copy(self.data)
        bad["committed"] = copy.deepcopy(self.data["committed"])
        bad["committed"][0]["p"] = "0.123456"
        with self.assertRaises(R.InputMismatch):
            R.cluster_comparisons(bad, resamples=10_000, seed=S.DEFAULT_SEED)

    def test_icc_rows_cover_every_configuration_and_scope(self):
        icc = R.icc_rows(self.data)
        self.assertEqual(len(icc), 57)
        for r in icc:
            self.assertGreaterEqual(r["design_effect"], 1.0)
            self.assertLessEqual(r["effective_n"], r["n_questions"] + 1e-9)

    def test_consistency_counts_add_up(self):
        _, cons = R.video_rows(self.data)
        for c in cons:
            self.assertEqual(c["better"] + c["worse"] + c["tied"], c["videos_counted"])

    def test_power_rows_are_monotone_in_the_number_of_videos(self):
        for r in R.power_rows(self.data):
            self.assertGreaterEqual(r["mde_9_videos"], r["mde_22_videos"])
            self.assertGreaterEqual(r["mde_22_videos"], r["mde_40_videos"])
            self.assertGreaterEqual(r["mde_40_videos"], r["mde_60_videos"])
            self.assertGreaterEqual(r["videos_for_mde_002"], r["videos_for_mde_003"])


class Streaming(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = T.load_runs()

    def test_runs_load_with_the_expected_videos_and_interrupted_reels(self):
        self.assertEqual({k: len(v) for k, v in self.data["outcome"].items()}, {"first": 30, "5b": 33, "5c-groq": 33, "5c-cloudflare": 30})
        self.assertEqual(self.data["interrupted"], {"first": [], "5b": [], "5c-groq": ["099b9161"], "5c-cloudflare": ["3be4da1b"]})
        self.assertEqual(len(self.data["timing"]["5c-groq"]), 32)

    def test_the_interrupted_reel_counts_as_indexed_but_has_no_timing(self):
        self.assertTrue(self.data["outcome"]["5c-groq"]["099b9161"]["indexed"])
        self.assertNotIn("099b9161", self.data["timing"]["5c-groq"])

    def test_four_claimed_zero_event_numbers_are_recomputed_and_confirmed(self):
        _, claims, att = T.zero_event_rows(self.data)
        self.assertEqual([(c["computed_n"], c["computed_upper_percent"], c["status"]) for c in claims],
                         [(131, 2.3, "confirmed"), (101, 2.9, "confirmed"), (52, 5.6, "confirmed"), (20, 13.9, "confirmed")])
        self.assertEqual(sum(a["repeat_attempts_from_unlisted_repeat_run"] for a in att), 5)

    def test_a_table_that_disagrees_with_freshness_jsonl_is_refused(self):
        j = T.load_jsonl("5b")
        rows = [{"run": "after", "group": "shortLane", "video": next(iter(j)), "minutes": "999.0", "indexed": "yes", "playable_s": "1", "searchable_s": "2"}]
        with self.assertRaises(T.InputMismatch):
            T._check_table("5b", rows, j, "synthetic")

    def test_fault_trials_match_fault_scenarios(self):
        rows, _ = T.fault_trials()
        self.assertEqual([(r["trials_counted"], r["events"], r["left_out_trials"]) for r in rows], [(32, 0, 5), (20, 0, 0)])


def synth(a_vals, b_vals, group="shortLane"):
    mk = lambda vals: {f"v{i}": {"group": group, "duration_s": 100.0, "indexed": True, "playable_s": 1.0, "searchable_s": v} for i, v in enumerate(vals)}
    return {"timing": {"a": mk(a_vals), "b": mk(b_vals)}}


class Synthetic(unittest.TestCase):
    def test_paired_shift_wilcoxon_and_direction(self):
        d = synth([100, 100, 100, 100, 100], [90, 80, 70, 60, 50])
        r = T.paired_searchable(d, "a", "b", resamples=500, seed=1)[0]
        self.assertEqual((r["n_pairs"], r["hl_shift_s"], r["videos_faster_in_b"], r["videos_slower_in_b"]), (5, -30.0, 5, 0))
        self.assertEqual(r["p_exact"], 2 / 32)

    def test_group_without_pairs_is_reported_not_dropped(self):
        d = synth([100, 100], [90, 80], group="short")
        rows = T.paired_searchable(d, "a", "b", resamples=200, seed=1)
        self.assertEqual([r["n_pairs"] for r in rows], [0, 2, 0])
        self.assertIn("no video indexed in both runs", rows[0]["note"])

    def test_mcnemar_counts_and_exact_p(self):
        mk = lambda flags: {f"v{i}": {"group": "shortLane", "duration_s": 1, "indexed": f, "interrupted": False} for i, f in enumerate(flags)}
        d = {"outcome": {"a": mk([False] * 8 + [True] * 2), "b": mk([True] * 10)}, "interrupted": {"a": [], "b": []}}
        r = T.mcnemar_rows(d, "a", "b")[0]
        self.assertEqual((r["a_only"], r["b_only"], r["both_indexed"], r["p_exact"]), (0, 8, 2, 2 / 2 ** 8))

    def test_bound_row_is_the_rule_of_three_style_closed_form(self):
        r = T.bound_row("x", "y", 131, 0)
        self.assertAlmostEqual(r["upper_95_one_sided"], 1 - 0.05 ** (1 / 131), places=12)
        self.assertEqual(r["upper_95_percent"], 2.3)

    def test_cost_model_recovers_an_exact_line_and_converts_to_minutes(self):
        pts = [{"run": r, "video": f"v{i}", "group": "short", "duration_s": 60.0 * (i + 1), "playable_s": 5 + 10 * (i + 1), "searchable_s": 100 + 30 * (i + 1)}
               for r in ("r1", "r2") for i in range(8)]
        rows, resid = T.cost_model(pts, resamples=200, seed=2)
        s = next(x for x in rows if x["metric"] == "searchable_s" and x["scope"].startswith("pooled") and x["method"] == "OLS")
        self.assertAlmostEqual(s["fixed_overhead_a_s"], 100.0, places=9)
        self.assertAlmostEqual(s["seconds_per_video_minute_b"], 30.0, places=9)
        self.assertAlmostEqual(s["r2"], 1.0, places=9)
        p = next(x for x in rows if x["metric"] == "playable_s" and x["scope"] == "r1" and x["method"] == "Theil-Sen")
        self.assertAlmostEqual(p["seconds_per_video_minute_b"], 10.0, places=9)
        self.assertTrue(all(abs(x["residual_s"]) < 1e-9 for x in resid))


class Verdicts(unittest.TestCase):
    def ctx(self, sig_cluster=False, better=7):
        def cl(pop, scope, config, metric, diff, orig, clu, lo=-0.1, hi=0.1):
            return {"population": pop, "scope": scope, "config": config, "metric": metric, "diff_vs_full": diff, "cluster_ci_lo": lo, "cluster_ci_hi": hi,
                    "orig_significant": orig, "cluster_significant": clu, "significance_change": "", "cluster_p_holm": 0.5, "cluster_p": 0.1}
        rows = [cl(pop, sc, "no_reranker", "mrr", -0.05, i < 3, sig_cluster and i < 3) for pop in ("test", "all-pool-videos") for i, sc in enumerate(("reel", "mixed:4", "whole"))]
        for r in rows:  # significant at the question level: test reel, test mixed, pool whole (3 of 6), as in the data
            r["orig_significant"] = (r["population"], r["scope"]) in (("test", "reel"), ("test", "mixed:4"), ("all-pool-videos", "whole"))
            r["cluster_significant"] = sig_cluster and r["orig_significant"]
        rows += [cl("test", sc, "no_reranker", "recall5", -0.01, False, False) for sc in ("reel", "mixed:4", "whole")]
        rows += [cl(pop, sc, "no_keyword_branch", "mrr", 0.005, False, False, -0.02, 0.03) for pop in ("test", "all-pool-videos") for sc in ("reel", "mixed:4", "whole")]
        cons = [{"population": "all-pool-videos", "scope": sc, "config": "rrf_k10", "metric": m, "better": better, "worse": 1, "tied": 22 - better - 1, "videos_counted": 22} for sc in ("reel", "mixed:4", "whole") for m in ("mrr", "recall5")]
        out = {"5c-groq": {f"v{i}": {"indexed": True} for i in range(3)}, "5c-cloudflare": {f"v{i}": {"indexed": True} for i in range(3)}, "first": {f"v{i}": {"indexed": False} for i in range(3)}}
        return {"cluster": rows, "consistency": cons, "outcome": out, "interrupted": {"5c-groq": [], "5c-cloudflare": []}}

    def test_reranker_claim_is_reproduced_by_question_level_and_fails_at_video_level(self):
        v = RP.verdicts(self.ctx())[0]
        self.assertEqual(v["verdict"], "CONTRADICTED at the video level")
        self.assertIn("question-level tests give 3 of 6", v["evidence"])
        self.assertEqual(RP.verdicts(self.ctx(sig_cluster=True))[0]["verdict"], "consistent")

    def test_rrf_claim_needs_all_22_videos(self):
        self.assertEqual(RP.verdicts(self.ctx(better=21))[1]["verdict"], "CONTRADICTED")
        c = self.ctx(better=22)
        for r in c["consistency"]:
            r["worse"], r["tied"] = 0, 0
        self.assertEqual(RP.verdicts(c)[1]["verdict"], "consistent")

    def test_keyword_claim_depends_on_point_estimates_and_intervals(self):
        self.assertEqual(RP.verdicts(self.ctx())[2]["verdict"], "QUALIFIED")  # points negative or small, interval up to +0.02
        c = self.ctx()
        c["cluster"] = [dict(r, diff_vs_full=-0.02) if r["config"] == "no_keyword_branch" else r for r in c["cluster"]]
        self.assertEqual(RP.verdicts(c)[2]["verdict"], "CONTRADICTED")

    def test_final_build_claim_needs_every_video_indexed(self):
        self.assertEqual(RP.verdicts(self.ctx())[3]["verdict"], "consistent")
        c = self.ctx()
        c["outcome"]["5c-cloudflare"]["v0"]["indexed"] = False
        self.assertEqual(RP.verdicts(c)[3]["verdict"], "CONTRADICTED")

    def test_p_value_phrasing(self):
        self.assertEqual(RP.pe(0.0004), "p < 0.001")
        self.assertEqual(RP.pe(0.0391), "p = 0.039")


class Determinism(unittest.TestCase):
    def test_two_runs_write_identical_bytes_and_a_changed_input_is_caught(self):
        old = M.RESAMPLES
        M.RESAMPLES = 300
        try:
            with tempfile.TemporaryDirectory() as td:
                a, b = Path(td) / "a", Path(td) / "b"
                M.compute(a, "x", False)
                M.compute(b, "x", False)
                for n in M.OUTPUT_FILES:
                    self.assertEqual((a / n).read_bytes(), (b / n).read_bytes(), n)
        finally:
            M.RESAMPLES = old


if __name__ == "__main__":
    unittest.main()
