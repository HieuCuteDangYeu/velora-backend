import csv
import json
import random
import shutil
import tempfile
import unittest
from pathlib import Path

import ablation as A
import analyze as Z

BANDS = ["3-10min", "10-30min", "30-60min", "60-120min"]


def make_item(video, q, scope, rng):
    reel = f"reel-{video}"
    gold = {"startSec": 100.0, "endSec": 160.0}
    cands = []
    n = 24
    v_order = list(range(n))
    k_order = list(range(n))
    rng.shuffle(k_order)
    for i in range(n):
        relevant = i == rng.randrange(0, 6) or i == 0 and q % 2 == 0
        cands.append({
            "id": f"{reel}:c{i}", "reelId": reel if relevant or rng.random() < 0.8 else "reel-other",
            "startTime": 110.0 if relevant else 300.0 + 10 * i, "endTime": 150.0 if relevant else 340.0 + 10 * i,
            "vectorRank": v_order[i] + 1, "vectorDistance": 0.1 + 0.02 * v_order[i],
            "keywordRank": k_order[i] + 1, "keywordScore": 1.0 - 0.03 * k_order[i],
        })
    return {
        "caseId": f"{video}-q{q}", "scope": scope, "fixtureId": video, "type": "detail" if q % 3 else "timestamp",
        "datasetSplit": "dev", "goldReelId": reel, "gold": gold, "durationBand": BANDS[hash(video) % 4 if False else int(video[1:]) % 4],
        "candidates": cands,
    }


def write_run(root: Path, videos=10, per=6, with_rerank=True, held_out=False):
    (root / "items").mkdir(parents=True)
    (root / "rerank").mkdir()
    rng = random.Random(7)
    for v in range(videos):
        for q in range(per):
            for scope in ("reel", "mixed:4", "whole"):
                it = make_item(f"v{v}", q, scope, rng)
                if held_out:
                    it["datasetSplit"] = "heldout"
                iid = f"{it['caseId']}|{scope}"
                key = A.item_key(iid)
                (root / "items" / f"{key}.json").write_text(json.dumps({"id": iid, "result": it}))
                if with_rerank:
                    scores = {c["id"]: rng.random() for c in it["candidates"]}
                    (root / "rerank" / f"{key}.json").write_text(json.dumps({"itemId": iid, "scores": scores}))


def read_csv(path):
    with open(path) as f:
        return list(csv.DictReader(f))


class AnalyzeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def run_analysis(self, name="run", **kw):
        d = self.tmp / name
        write_run(d, **kw)
        Z.RESAMPLES = 300  # speed only; the real default (10,000) is covered by the stats tests
        Z.main([str(d)] + kw.pop("argv", []))
        return d

    def test_outputs_one_row_per_config_and_scope_with_intervals(self):
        d = self.run_analysis()
        rows = read_csv(d / "table.csv")
        self.assertEqual(len(rows), len(A.CONFIGS) * 3)
        self.assertEqual({r["scope"] for r in rows}, {"reel", "mixed:4", "whole"})
        r = next(r for r in rows if r["config"] == "full" and r["scope"] == "reel")
        self.assertRegex(r["mrr_ci"], r"^\d\.\d{3} \[\d\.\d{2}, \d\.\d{2}\]$")
        self.assertLessEqual(float(r["mrr_lo"]), float(r["mrr"]))
        self.assertLessEqual(float(r["mrr"]), float(r["mrr_hi"]))
        for f in ("table_all_videos.csv", "table_content_only.csv", "temporal.csv", "comparisons.csv", "convex_grid.csv", "summary.md", "convex_sensitivity.svg", "split.json", "analysis.json"):
            self.assertTrue((d / f).exists(), f)
        self.assertTrue((d / "convex_sensitivity.svg").read_text().startswith("<svg"))
        # the convex row is reported on test videos only
        self.assertNotIn("convex_tuned", {r["config"] for r in read_csv(d / "table_all_videos.csv")})
        self.assertEqual(len(read_csv(d / "convex_grid.csv")), 66)

    def test_comparisons_are_holm_corrected_and_skip_identical_configs(self):
        d = self.run_analysis()
        comps = read_csv(d / "comparisons.csv")
        self.assertNotIn("no_section_summaries", {c["config"] for c in comps})
        self.assertNotIn("full", {c["config"] for c in comps})
        self.assertEqual({c["test"] for c in comps}, {"mcnemar_recall5", "permutation_rr"})
        for c in comps:
            self.assertGreaterEqual(float(c["p_holm"]), float(c["p"]) - 1e-12)
            self.assertLessEqual(float(c["p_holm"]), 1.0)
        # no_tag_branch ranks exactly like full here (no tag scores), so it is reported as uninformative, not tested
        self.assertNotIn("no_tag_branch", {c["config"] for c in comps})
        note = next(r for r in read_csv(d / "table.csv") if r["config"] == "no_tag_branch")["note"]
        self.assertEqual(note, "uninformative: ranks every pool exactly like full")
        self.assertIn("**no_tag_branch**: uninformative", (d / "summary.md").read_text())

    def test_convex_weights_come_from_dev_videos_only(self):
        a = self.run_analysis("a")
        w1 = json.loads((a / "analysis.json").read_text())["convex_weights"]
        split = json.loads((a / "split.json").read_text())
        # rewrite every TEST-video item with scrambled candidates: the chosen weights must not move
        b = self.tmp / "b"
        shutil.copytree(a, b)
        rng = random.Random(99)
        for f in (b / "items").glob("*.json"):
            raw = json.loads(f.read_text())
            if raw["result"]["fixtureId"] in split["test"]:
                for c in raw["result"]["candidates"]:
                    c["vectorDistance"], c["keywordScore"] = rng.random(), rng.random()
                f.write_text(json.dumps(raw))
        Z.main([str(b)])
        self.assertEqual(json.loads((b / "analysis.json").read_text())["convex_weights"], w1)
        self.assertFalse(set(split["dev"]) & set(split["test"]))

    def test_rerun_is_identical(self):
        a = self.run_analysis("a")
        before = (a / "table.csv").read_text(), (a / "comparisons.csv").read_text()
        Z.main([str(a)])
        self.assertEqual(before, ((a / "table.csv").read_text(), (a / "comparisons.csv").read_text()))

    def test_missing_rerank_scores_are_listed_and_never_guessed(self):
        d = self.run_analysis("m", with_rerank=False)
        needed = json.loads((d / "needed_rerank.json").read_text())
        self.assertGreater(len(needed), 0)
        meta = json.loads((d / "analysis.json").read_text())
        self.assertEqual(meta["dropped_for_missing_rerank"], meta["n_items"])
        self.assertEqual(read_csv(d / "table.csv"), [])

    def test_retrieval_stage_needs_no_rerank_scores(self):
        d = self.tmp / "r"
        write_run(d, with_rerank=False)
        Z.RESAMPLES = 300
        Z.main([str(d), "--stage", "retrieval"])
        rows = read_csv(d / "table.csv")
        self.assertEqual(len(rows), len(A.CONFIGS) * 3)
        full = next(r for r in rows if r["config"] == "full" and r["scope"] == "whole")
        norr = next(r for r in rows if r["config"] == "no_reranker" and r["scope"] == "whole")
        self.assertEqual(full["mrr"], norr["mrr"])

    def test_held_out_rows_are_refused(self):
        d = self.tmp / "h"
        write_run(d, held_out=True)
        with self.assertRaises(SystemExit):
            Z.main([str(d)])


if __name__ == "__main__":
    unittest.main()
