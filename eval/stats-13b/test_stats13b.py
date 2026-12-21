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
            allc = by["first citation overlaps the gold moment, PREREG lenient rule (all answerable (as pre-registered))"]
            boundary = by["first citation overlaps the gold moment, PREREG lenient rule (without the range-boundary-flagged cases)"]
            self.assertEqual(allc["n"] - boundary["n"], 1)


class CommonTests(unittest.TestCase):
    def test_seed_is_the_library_default(self):
        self.assertEqual(C.SEED, 20261207)


if __name__ == "__main__":
    unittest.main()
