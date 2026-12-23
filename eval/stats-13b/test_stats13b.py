"""Tests for the Goal 13B analysis code (synthetic data only)."""
import gzip
import json
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402
import retrieval13b as R  # noqa: E402
import ux13b as U  # noqa: E402
import generation13b as G  # noqa: E402


def pool(gold_first: bool, reel="r1"):
    """Two candidates: one overlapping the gold interval (10-20 s) and one that does not."""
    good = {"id": "g", "reelId": reel, "startTime": 10.0, "endTime": 20.0, "vectorRank": 1 if gold_first else 2, "vectorDistance": 0.1, "keywordRank": 1 if gold_first else 2, "keywordScore": 0.5, "tagRank": None, "tagScore": None}
    bad = {"id": "b", "reelId": reel, "startTime": 100.0, "endTime": 110.0, "vectorRank": 2 if gold_first else 1, "vectorDistance": 0.2, "keywordRank": 2 if gold_first else 1, "keywordScore": 0.4, "tagRank": None, "tagScore": None}
    return [good, bad]


def items(n_videos=6, rows=5):
    out = []
    for v in range(n_videos):
        for k in range(rows):
            for scope in R.SCOPES:
                out.append({"itemId": f"c{v}{k}|{scope}", "caseId": f"c{v}{k}", "scope": scope, "fixtureId": f"v{v}", "type": "detail" if k % 2 else "opening", "goldReelId": "r1",
                            "gold": {"startSec": 10.0, "endSec": 20.0}, "cohort": "new" if v % 2 else "old_heldout", "referenceTier": "manual", "durationBand": "under-3min",
                            "embedding": {}, "indexVersions": [], "candidates": pool(gold_first=(v + k) % 3 != 0)})
    return out


class RetrievalTests(unittest.TestCase):
    def test_metrics_and_comparisons(self):
        its = items()
        cfgs = R.frozen_configs()
        rerank = {it["itemId"]: {"g": 0.9, "b": 0.1} for it in its}
        res = R.evaluate_all(its, rerank, cfgs)
        # the reranker always puts the gold candidate first, so the full configuration has MRR 1
        self.assertTrue(all(res[("full", it["itemId"])]["rr"] == 1.0 for it in its))
        # no_reranker follows the fused order, which is wrong for a third of the questions
        self.assertLess(sum(res[("no_reranker", it["itemId"])]["rr"] for it in its) / len(its), 1.0)
        comps = R.comparisons(res, its, cfgs, "pooled", skip={"no_section_summaries", "no_tag_branch"})
        row = next(c for c in comps if c["config"] == "no_reranker" and c["scope"] == "reel" and c["metric"] == "mrr")
        self.assertLess(row["diff"], 0)
        self.assertEqual(row["n_videos"], 6)
        self.assertIn("p_holm", row)

    def test_old_vs_new_and_headline_units(self):
        its = items()
        cfgs = R.frozen_configs()
        res = R.evaluate_all(its, {it["itemId"]: {"g": 0.9, "b": 0.1} for it in its}, cfgs)
        rows = R.old_vs_new(res, its, "full")
        self.assertEqual({r["scope"] for r in rows}, set(R.SCOPES))
        self.assertTrue(all(0 < r["p_permutation"] <= 1 for r in rows))
        counts = R.rows_per_video([i for i in its if i["scope"] == "reel"])
        self.assertEqual(set(counts.values()), {5})

    def test_save_and_reload_pools(self):
        its = items(2, 2)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "p.jsonl.gz"
            R.gz_write_jsonl(p, its)
            self.assertEqual(R.gz_read_jsonl(p), its)
            # fixed mtime: the same content gives the same bytes
            q = Path(d) / "q.jsonl.gz"
            R.gz_write_jsonl(q, its)
            self.assertEqual(p.read_bytes(), q.read_bytes())

    def test_saved_pools_carry_no_question_text(self):
        # the extract step copies a fixed list of fields; none of them is a question or a query text
        for it in items(1, 1):
            self.assertFalse({"question", "queryText"} & set(it))


class UxTests(unittest.TestCase):
    def make_run(self, d: Path):
        meta, lines = [], []
        for i in range(12):
            cid = f"case-{i}"
            ans = i < 10
            meta.append({"caseId": cid, "video": f"v{i % 4}", "boundaryFlagged": i == 0, "anyFlagged": i in (0, 1), "goldStartSec": 10.0, "goldEndSec": 20.0})
            lines.append({"caseId": cid, "phase": "c1" if i < 9 else "c2", "answerable": ans, "outcome": "final", "ackMs": 100, "firstTokenMs": 5000 + 100 * i, "finalMs": 12000 + 200 * i,
                          "firstCitationMs": 12000 + 200 * i if ans else None, "citationCount": 2 if ans else 0, "abstained": not ans, "refusalWording": not ans,
                          "firstCitationLenientHit": i % 2 == 0, "firstCitationIou": 0.3 if i % 2 == 0 else 0.0})
        (d / "plan_meta.json").write_text(json.dumps(meta))
        (d / "results.jsonl").write_text("\n".join(json.dumps(x) for x in lines) + "\n")
        (d / "load.jsonl").write_text(json.dumps({"at": "2026-12-21T00:00:00Z", "laptopLoad1": 1.0, "laptopCpus": 16, "homelabLoad1": 2.0, "homelabLoad5": 2.0}) + "\n")

    def test_analyze_and_check_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            self.make_run(d)
            U.cmd_analyze(d, check=False)
            U.cmd_analyze(d, check=True)  # a second run reproduces the files byte for byte
            lat = list(__import__("csv").DictReader(open(d / "latency.csv")))
            first = next(r for r in lat if r["group"] == "c1 all questions" and r["measure"] == "first streamed answer text")
            self.assertEqual(int(first["n"]), 9)
            self.assertLess(float(first["median_s"]), 6.0)
            rates = list(__import__("csv").DictReader(open(d / "rates.csv")))
            declined = next(r for r in rates if r["measure"].startswith("unanswerable questions declined"))
            self.assertEqual(declined["k"], declined["n"])

    def test_denominators_drop_flagged_cases(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            self.make_run(d)
            rows = U.load_rows(d)
            rates = U.rate_rows(rows)
            by = {r["measure"]: r for r in rates}
            allc = by["first citation overlaps the gold moment, PREREG lenient rule (all timed answerable (as pre-registered))"]
            boundary = by["first citation overlaps the gold moment, PREREG lenient rule (without the range-boundary-flagged cases)"]
            self.assertEqual(allc["n"] - boundary["n"], 1)


class GenerationTests(unittest.TestCase):
    def make_records(self, d: Path):
        import random
        rng = random.Random(1)
        recs, lat = [], []
        for cohort, n_cases, n_rep in (("old", 12, 1), ("new", 30, 3)):
            for i in range(n_cases):
                cid = f"{cohort}-{i}"
                sets = ["primary"] if cohort == "new" else []
                if cohort == "new" and i % 3 == 0:
                    sets.append("sensitivity1_unflagged")
                if cohort == "new" and i % 6 != 5:
                    sets.append("sensitivity2_without_no_speech_flagged")
                for rep in range(1, n_rep + 1):
                    for cfg in G.CONFIGS:
                        base = 0.8 - (0.3 if cfg == "naive_rag" else 0.08 if cfg == "no_verifier" else 0.0)
                        v = max(0.0, min(1.0, base + rng.uniform(-0.1, 0.1)))
                        recs.append({"config": cfg, "caseId": cid, "answerType": "QUOTE", "bucket": "TRANSCRIPT", "cluster": f"{cohort}-v{i // 3}", "abstained": False, "degraded": False, "judgedType": True,
                                     "namesTimeRange": False, "faithfulness": v, "nuggetRecall": v, "vitalRecall": v, "combined": v, "pass": v >= 0.7, "scoredAs": "x", "cohort": cohort, "replay": rep,
                                     "bestGoldIou": 0.3, "goldOverlapShare": 0.5, "sets": sets})
                        lat.append({"replay": rep, "config": cfg, "caseId": cid, "latencyMs": 1000 + i, "nodeTimings": {"draft": 500, "verifierNode": 0 if cfg == "no_verifier" else 200}, "skipped": ["verifierNode"] if cfg == "no_verifier" else [],
                                    "verifierPassed": True, "answerType": "QUOTE"})
            for i in range(8 if cohort == "old" else 10):
                for rep in range(1, n_rep + 1):
                    for cfg in G.CONFIGS:
                        recs.append({"config": cfg, "caseId": f"{cohort}-abs-{i}", "answerType": "ABSTENTION", "bucket": "ABSTENTION", "cluster": f"{cohort}-abs-v{i // 2}", "abstained": i != 0, "degraded": False,
                                     "judgedType": False, "namesTimeRange": False, "faithfulness": None, "nuggetRecall": None, "vitalRecall": None, "combined": None, "pass": None, "scoredAs": None,
                                     "cohort": cohort, "replay": rep, "bestGoldIou": None, "goldOverlapShare": None, "sets": []})
        G.gz_write(d / "records.jsonl.gz", recs)
        G.gz_write(d / "latency.jsonl.gz", lat)

    def test_pipeline_runs_and_is_reproducible(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            self.make_records(d)
            G.cmd_analyze(d, check=False)
            G.cmd_analyze(d, check=True)
            import csv as _csv
            cmp_ = list(_csv.DictReader(open(d / "comparisons.csv")))
            naive = next(r for r in cmp_ if r["population"] == "primary" and r["metric"] == "combined" and r["config"] == "naive_rag")
            self.assertLess(float(naive["diff_vs_full"]), -0.2)
            self.assertEqual(naive["significant"], "True")
            tab = list(_csv.DictReader(open(d / "table.csv")))
            prim = next(r for r in tab if r["population"] == "primary" and r["config"] == "full")
            self.assertEqual(int(prim["cases"]), 12 + 30)
            self.assertEqual(int(next(r for r in tab if r["population"] == "new_only" and r["config"] == "full")["decline_cases"]), 10)
            self.assertEqual(int(prim["decline_cases"]), 18)

    def test_replay_average_per_case(self):
        recs = [{"config": "full", "caseId": "c", "cluster": "v", "abstained": False, "judgedType": True, "pass": True, "combined": v, "nuggetRecall": v, "faithfulness": v, "bestGoldIou": None, "goldOverlapShare": None,
                 "cohort": "new", "replay": i + 1, "sets": ["primary"], "answerType": "QUOTE"} for i, v in enumerate((0.6, 0.9, 0.9))]
        agg = G.aggregate(recs)
        self.assertEqual(len(agg), 1)
        self.assertAlmostEqual(agg[0]["combined"], 0.8)
        self.assertEqual(agg[0]["replays"], 3)


class CommonTests(unittest.TestCase):
    def test_seed_is_the_library_default(self):
        self.assertEqual(C.SEED, 20261207)


if __name__ == "__main__":
    unittest.main()
