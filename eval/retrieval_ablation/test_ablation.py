import math
import unittest

import ablation as A


def cand(i, reel="r", start=0.0, end=10.0, **kw):
    return {"id": i, "reelId": reel, "startTime": start, "endTime": end, **kw}


GOLD = {"startSec": 10.0, "endSec": 20.0}  # need = min(5, 0.3 * 10) = 3 s


class IntervalTests(unittest.TestCase):
    def test_lenient_hit_needs_min_5s_or_30_percent_of_gold(self):
        self.assertFalse(A.lenient_hit(cand("a", start=18, end=25), GOLD, "r"))  # 2 s overlap < 3 s
        self.assertTrue(A.lenient_hit(cand("a", start=17, end=25), GOLD, "r"))  # exactly 3 s
        self.assertTrue(A.lenient_hit(cand("a", start=0, end=100), GOLD, "r"))
        self.assertFalse(A.lenient_hit(cand("a", reel="other", start=10, end=20), GOLD, "r"))
        self.assertFalse(A.lenient_hit({"id": "a", "reelId": "r"}, GOLD, "r"))  # no time span
        # a long gold interval caps the need at 5 s
        long_gold = {"startSec": 0.0, "endSec": 100.0}
        self.assertFalse(A.lenient_hit(cand("a", start=96, end=110), long_gold, "r"))  # 4 s
        self.assertTrue(A.lenient_hit(cand("a", start=95, end=110), long_gold, "r"))  # 5 s

    def test_iou(self):
        self.assertAlmostEqual(A.iou(cand("a", start=15, end=25), GOLD, "r"), 5 / 15)
        self.assertEqual(A.iou(cand("a", start=10, end=20), GOLD, "r"), 1.0)
        self.assertEqual(A.iou(cand("a", start=30, end=40), GOLD, "r"), 0.0)
        self.assertEqual(A.iou(cand("a", reel="x", start=10, end=20), GOLD, "r"), 0.0)


class RankingTests(unittest.TestCase):
    pool = [
        cand("a", vectorRank=1, keywordRank=3),
        cand("b", vectorRank=2),
        cand("c", keywordRank=1),
        cand("d", vectorRank=3, keywordRank=2),
    ]

    def test_rrf_k60_known_order_and_scores(self):
        # a: 1/61+1/63  d: 1/63+1/62  c: 1/61  b: 1/62
        order = [c["id"] for c in A.rank_rrf(self.pool, 60, A.BRANCHES)]
        self.assertEqual(order, ["a", "d", "c", "b"])
        self.assertGreater(1 / 61 + 1 / 63, 1 / 63 + 1 / 62)

    def test_branch_subsets(self):
        self.assertEqual([c["id"] for c in A.rank_rrf(self.pool, 60, ("vector",))], ["a", "b", "d"])
        self.assertEqual([c["id"] for c in A.rank_rrf(self.pool, 60, ("keyword",))], ["c", "d", "a"])
        self.assertEqual([c["id"] for c in A.rank_rrf(self.pool, 60, ("tag",))], [])

    def test_k_changes_the_winner(self):
        # x: vector rank 1 only. y: vector rank 4 and keyword rank 4.
        pool = [cand("x", vectorRank=1), cand("y", vectorRank=4, keywordRank=4)]
        self.assertEqual(A.rank_rrf(pool, 60, A.BRANCHES)[0]["id"], "y")  # 2/64 = 0.03125 > 1/61 = 0.01639
        self.assertEqual(A.rank_rrf(pool, 1, A.BRANCHES)[0]["id"], "x")  # 1/2 = 0.5 > 2/5 = 0.4

    def test_ties_break_by_id(self):
        pool = [cand("b", vectorRank=1), cand("a", vectorRank=1)]
        self.assertEqual([c["id"] for c in A.rank_rrf(pool, 60, ("vector",))], ["a", "b"])

    def test_minmax_matches_the_sql_rule(self):
        self.assertEqual(A.minmax([1.0, 3.0, 2.0]), [0.0, 1.0, 0.5])
        self.assertEqual(A.minmax([2.0, None, 2.0]), [1.0, 0.0, 1.0])  # one distinct score
        self.assertEqual(A.minmax([None, None]), [0.0, 0.0])

    def test_convex_known_answer(self):
        pool = [
            cand("a", vectorDistance=0.1, keywordScore=0.0),  # vector 0.9
            cand("b", vectorDistance=0.5, keywordScore=1.0),  # vector 0.5
            cand("c", vectorDistance=0.3),                    # vector 0.7, no keyword
        ]
        # vector norm: a 1.0, b 0.0, c 0.5 ; keyword norm: a 0.0, b 1.0, c 0.0 (absent)
        w = {"vector": 3, "keyword": 1, "tag": 0}  # normalised 0.75 / 0.25 / 0
        scores = {"a": 0.75, "b": 0.25, "c": 0.375}
        order = [c["id"] for c in A.rank_convex(pool, w)]
        self.assertEqual(order, sorted(scores, key=lambda k: -scores[k]))
        self.assertEqual(order, ["a", "c", "b"])
        # keyword-heavy weights flip the order
        self.assertEqual([c["id"] for c in A.rank_convex(pool, {"vector": 0.1, "keyword": 0.9, "tag": 0})][0], "b")

    def test_convex_weights_are_normalised_and_validated(self):
        self.assertEqual(A.normalised_weights({"vector": 2, "keyword": 1, "tag": 1}), {"vector": 0.5, "keyword": 0.25, "tag": 0.25})
        with self.assertRaises(ValueError):
            A.normalised_weights({"vector": 0, "keyword": 0, "tag": 0})

    def test_rerank_reorders_the_head_and_keeps_the_tail(self):
        ranked = [cand(str(i)) for i in range(5)]
        out = A.apply_rerank(ranked, {"0": 0.1, "1": 0.9, "2": 0.5}, top=3)
        self.assertEqual([c["id"] for c in out], ["1", "2", "0", "3", "4"])
        with self.assertRaises(KeyError):
            A.apply_rerank(ranked, {"0": 0.1}, top=3)


class MetricTests(unittest.TestCase):
    def test_score_ranking_known_answer(self):
        # relevant at ranks 2 and 4; two relevant candidates exist in the pool
        ranked = [cand("n1", start=0, end=1), cand("h1", start=10, end=20), cand("n2", start=0, end=1), cand("h2", start=12, end=20)]
        s = A.score_ranking(ranked, GOLD, "r", pool_relevant=2)
        self.assertEqual(s["rr"], 0.5)
        self.assertEqual((s["r1"], s["r5"]), (0.0, 1.0))
        self.assertAlmostEqual(s["ndcg10"], 0.6509209298071326)  # (1/log2 3 + 1/log2 5) / (1 + 1/log2 3)
        self.assertEqual(s["iou"], 0.0)  # top-1 is not near the gold

    def test_perfect_and_empty(self):
        perfect = A.score_ranking([cand("h", start=10, end=20)], GOLD, "r", 1)
        self.assertEqual((perfect["rr"], perfect["r1"], perfect["ndcg10"], perfect["iou"]), (1.0, 1.0, 1.0, 1.0))
        self.assertEqual(perfect["iou_ge_07"], 1.0)
        empty = A.score_ranking([], GOLD, "r", 0)
        self.assertEqual((empty["rr"], empty["r5"], empty["ndcg10"], empty["iou"]), (0.0, 0.0, 0.0, 0.0))

    def test_iou_thresholds(self):
        # chunk 10-16 inside gold 10-20: iou 0.6 -> passes 0.3 and 0.5, not 0.7
        s = A.score_ranking([cand("h", start=10, end=16)], GOLD, "r", 1)
        self.assertAlmostEqual(s["iou"], 0.6)
        self.assertEqual((s["iou_ge_03"], s["iou_ge_05"], s["iou_ge_07"]), (1.0, 1.0, 0.0))

    def test_recall_at_5_ignores_hits_below_rank_5(self):
        ranked = [cand(f"n{i}", start=0, end=1) for i in range(5)] + [cand("h", start=10, end=20)]
        s = A.score_ranking(ranked, GOLD, "r", 1)
        self.assertEqual((s["r5"], s["rr"]), (0.0, 1 / 6))


class SplitAndGridTests(unittest.TestCase):
    def test_split_is_by_video_seeded_and_disjoint(self):
        vids = [f"v{i}" for i in range(20)]
        a, b = A.split_videos(vids), A.split_videos(list(reversed(vids)))
        self.assertEqual(a, b)  # order of input does not matter
        self.assertEqual(len(a["dev"]), 12)
        self.assertEqual(len(a["test"]), 8)
        self.assertFalse(set(a["dev"]) & set(a["test"]))
        self.assertEqual(sorted(a["dev"] + a["test"]), sorted(vids))
        self.assertNotEqual(a, A.split_videos(vids, seed=1))

    def test_grid_has_66_points_summing_to_one(self):
        grid = A.simplex_grid()
        self.assertEqual(len(grid), 66)
        self.assertTrue(all(abs(sum(w.values()) - 1) < 1e-9 for w in grid))
        self.assertEqual(len({tuple(w.values()) for w in grid}), 66)

    def test_grid_search_picks_the_better_weights_on_dev_items(self):
        # the right chunk has the best keyword score, the wrong one the best vector score
        pool = [
            cand("right", start=10, end=20, vectorDistance=0.6, keywordScore=1.0, vectorRank=2, keywordRank=1),
            cand("wrong", start=0, end=1, vectorDistance=0.1, keywordScore=0.1, vectorRank=1, keywordRank=2),
        ]
        item = {"candidates": pool, "gold": GOLD, "goldReelId": "r", "scope": "reel"}
        best = A.grid_search_convex([item])["best"]
        self.assertEqual(best["mrr_mean"], 1.0)
        self.assertEqual(A.rank_convex(pool, best["weights"])[0]["id"], "right")
        # all-vector weights put the wrong chunk first, so they must score lower
        all_vector = next(r for r in A.grid_search_convex([item])["rows"] if r["weights"] == {"vector": 1.0, "keyword": 0.0, "tag": 0.0})
        self.assertEqual(all_vector["mrr_mean"], 0.5)
        self.assertFalse(A.grid_search_convex([item])["tag_active"])
        self.assertEqual(best["weights"]["tag"], 0.0)  # tag scores do not exist, so a tag weight would do nothing

    def test_item_key_matches_the_node_harness(self):
        self.assertEqual(A.item_key("a"), "ca978112ca1bbdcafac231b3")
        self.assertEqual(A.item_key("div-1|reel"), "66999802cb15bf10f4e05d63")

    def test_length_buckets(self):
        self.assertEqual([A.length_bucket(b) for b in ("under-3min", "3-10min", "10-30min", "30-60min", "60-120min")],
                         ["<10min", "<10min", "10-60min", "10-60min", "60-120min"])


class CoverageTests(unittest.TestCase):
    def test_an_empty_branch_makes_the_rows_that_depend_on_it_uninformative(self):
        pool = [{"id": f"c{i}", "vectorRank": i + 1, "vectorDistance": 0.1 * (i + 1)} for i in range(4)]
        items = [{"candidates": pool}]
        configs = {n: dict(s, weights={"vector": 0.7, "keyword": 0.3, "tag": 0.0}) if s["kind"] == "convex" else s for n, s in A.CONFIGS.items()}
        why = A.uninformative_configs(items, configs)
        self.assertEqual(why["keyword_only"], "returns no candidate for any question")
        for name in ("vector_only", "no_keyword_branch", "rrf_k10", "rrf_k100", "convex_tuned"):
            self.assertEqual(why[name], "ranks every pool exactly like full", name)
        self.assertNotIn("no_reranker", why)
        self.assertEqual(A.branch_coverage(items)["keyword"], {"records_with_candidates": 0, "records": 1, "max_per_record": 0})
        tied = [{"candidates": [{"id": "b", "vectorRank": 1, "vectorDistance": 0.1}, {"id": "a", "vectorRank": 2, "vectorDistance": 0.1}]}]
        self.assertIn("order of exact ties", A.uninformative_configs(tied, configs)["convex_tuned"])
        both = [{"candidates": [dict(c, keywordRank=4 - i, keywordScore=float(i)) for i, c in enumerate(pool)]}]
        self.assertNotIn("vector_only", A.uninformative_configs(both, configs))


if __name__ == "__main__":
    unittest.main()
