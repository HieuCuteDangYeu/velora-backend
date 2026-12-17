import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import retrieval_lib as R  # noqa: E402


class Dense(unittest.TestCase):
    def test_cosine_order_and_ties(self):
        vecs = {"a": [1, 0], "b": [0.6, 0.8], "c": [0, 1], "d": [1, 0]}
        self.assertEqual(R.dense_rank([1, 0], vecs, ["a", "b", "c", "d"]), ["a", "d", "b", "c"])  # a and d tie, id order
        self.assertEqual(R.dense_rank([0, 2], vecs, ["a", "b", "c"], limit=2), ["c", "b"])  # unnormalised query is normalised
        self.assertEqual(R.dense_rank([1, 0], vecs, ["c"]), ["c"])

    def test_normalise(self):
        self.assertAlmostEqual(math.sqrt(sum(x * x for x in R.normalise([3, 4]))), 1.0)
        self.assertEqual(R.normalise([0, 0]), [0, 0])


class Rerank(unittest.TestCase):
    def test_head_reordered_tail_kept_stable(self):
        ranked = ["c1", "c2", "c3", "c4", "c5"]
        out = R.rerank_head(ranked, {"c1": 0.1, "c2": 0.9, "c3": 0.9}, top=3)
        self.assertEqual(out, ["c2", "c3", "c1", "c4", "c5"])  # c2 and c3 tie: original order kept; tail untouched

    def test_missing_score_is_an_error(self):
        with self.assertRaises(KeyError):
            R.rerank_head(["a", "b"], {"a": 1.0}, top=2)

    def test_no_scores_needed_beyond_the_head(self):
        self.assertEqual(R.rerank_head(["a", "b", "c"], {"a": 1.0, "b": 2.0}, top=2), ["b", "a", "c"])


class Scoring(unittest.TestCase):
    chunks = {
        "x1": {"reelId": "R", "startTime": 0.0, "endTime": 40.0},
        "x2": {"reelId": "R", "startTime": 100.0, "endTime": 140.0},
        "x3": {"reelId": "R", "startTime": 200.0, "endTime": 240.0},
        "y1": {"reelId": "S", "startTime": 100.0, "endTime": 140.0},
    }
    gold = {"startSec": 110.0, "endSec": 130.0}

    def test_first_relevant_at_rank_two(self):
        s = R.score_case(["y1", "x2", "x1"], self.chunks, self.gold, "R", ["x1", "x2", "x3", "y1"])
        self.assertAlmostEqual(s["rr"], 0.5)
        self.assertEqual((s["r1"], s["r5"]), (0.0, 1.0))
        self.assertEqual(s["iou"], 0.0)  # top-1 is from another reel

    def test_iou_of_the_top_result(self):
        s = R.score_case(["x2", "y1"], self.chunks, self.gold, "R", ["x2", "y1"])
        # chunk 100-140 against gold 110-130: intersection 20, union 40
        self.assertAlmostEqual(s["iou"], 0.5)
        self.assertEqual(s["r1"], 1.0)

    def test_nothing_relevant(self):
        s = R.score_case(["x1", "x3"], self.chunks, self.gold, "R", ["x1", "x3"])
        self.assertEqual((s["rr"], s["r5"], s["hit30"]), (0.0, 0.0, 0.0))


class Stats(unittest.TestCase):
    def test_paired_difference_known_answer(self):
        a = [1.0, 1.0, 1.0, 1.0, 0.0, 1.0]
        b = [0.0, 0.0, 1.0, 1.0, 0.0, 0.0]
        videos = ["v1", "v1", "v2", "v2", "v3", "v3"]
        t = R.paired_test(a, b, videos, binary=True)
        self.assertAlmostEqual(t["diff"], 0.5)
        self.assertEqual((t["a_only"], t["b_only"], t["videos"]), (3, 0, 3))
        self.assertAlmostEqual(t["p_mcnemar"], 0.25)  # exact two-sided, 3 discordant pairs all one way
        self.assertTrue(t["p_exact"])

    def test_summary_mean_and_interval_contains_it(self):
        s = R.summarise([0.0, 1.0, 1.0, 0.5], ["a", "a", "b", "b"])
        self.assertAlmostEqual(s["mean"], 0.625)
        self.assertLessEqual(s["lo"], s["mean"])
        self.assertGreaterEqual(s["hi"], s["mean"])

    def test_holm(self):
        rows = [{"p_flip": 0.01}, {"p_flip": 0.04}, {"p_flip": 0.03}]
        R.holm_in_place(rows)
        self.assertEqual([round(r["p_holm"], 4) for r in rows], [0.03, 0.06, 0.06])


if __name__ == "__main__":
    unittest.main()
