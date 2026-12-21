import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import spot_check as sc  # noqa: E402

HERE = Path(__file__).resolve().parent


def labels(verdicts, kinds=None):
    kinds = kinds or ["retrieval"] * len(verdicts)
    return {"format": "velora-spot-check-v1", "packetSha256": "x",
            "items": [{"itemId": f"ret:{i}", "kind": k, "verdict": v, "note": "secret note"} for i, (v, k) in enumerate(zip(verdicts, kinds))]}


class SpotCheck(unittest.TestCase):
    def test_rates_and_wilson(self):
        r = sc.analyse(labels(["correct"] * 54 + ["fixable"] * 4 + ["wrong"] * 2))
        o = r["overall"]
        self.assertEqual((o["marked"], o["correct"], o["fixable"], o["wrong"]), (60, 54, 4, 2))
        self.assertAlmostEqual(o["strict"]["rate"], 2 / 60)
        self.assertAlmostEqual(o["any"]["rate"], 6 / 60)
        # Wilson interval of 2/60 (checked by hand: centre 0.0599, half 0.0439)
        self.assertAlmostEqual(o["strict"]["low"], 0.0092, places=3)
        self.assertAlmostEqual(o["strict"]["high"], 0.1138, places=3)

    def test_zero_errors_has_a_positive_upper_bound(self):
        r = sc.analyse(labels(["correct"] * 30))["overall"]["strict"]
        self.assertEqual(r["rate"], 0.0)
        self.assertEqual(r["low"], 0.0)
        self.assertGreater(r["high"], 0.1)

    def test_kinds_are_separate_and_unmarked_are_left_out(self):
        data = labels(["correct", "wrong", None, "correct"], ["retrieval", "answer", "answer", "unanswerable"])
        r = sc.analyse(data, all_kinds=True)
        self.assertEqual(r["unmarked"], 1)
        self.assertEqual(set(r["byKind"]), {"retrieval", "answer", "unanswerable"})
        self.assertEqual(r["byKind"]["answer"]["marked"], 1)
        self.assertEqual(r["overall"]["marked"], 3)

    def test_default_uses_only_retrieval_rows(self):
        data = labels(["correct", "wrong", "wrong", None, "fixable"], ["retrieval", "answer", "unanswerable", "answer", "retrieval"])
        r = sc.analyse(data)
        self.assertEqual(set(r["byKind"]), {"retrieval"})
        self.assertEqual((r["overall"]["marked"], r["overall"]["fixable"], r["overall"]["wrong"]), (2, 1, 0))
        self.assertEqual(r["outsidePlan"], {"marked": 2, "unmarked": 1})
        self.assertEqual(r["unmarked"], 0)

    def test_answer_review_is_73_of_174_with_a_wilson_interval(self):
        a = sc.answer_review({"counts": {"nuggetCases": 174}, "reviewExport": {"flaggedCases": 73}})
        self.assertEqual((a["flagged"], a["cases"]), (73, 174))
        self.assertAlmostEqual(a["rate"], 73 / 174)
        # Wilson 95% interval of 73/174: centre (p + z2/2n)/(1+z2/n), by hand
        z2 = 1.959964 ** 2; n = 174; p = 73 / n
        centre = (p + z2 / (2 * n)) / (1 + z2 / n); half = 1.959964 * ((p * (1 - p) / n + z2 / (4 * n * n)) ** 0.5) / (1 + z2 / n)
        self.assertAlmostEqual(a["low"], centre - half, places=3)
        self.assertAlmostEqual(a["high"], centre + half, places=3)
        with self.assertRaises(ValueError):
            sc.answer_review({"counts": {"nuggetCases": 10}, "reviewExport": {"flaggedCases": 11}})

    def test_rejects_other_files_and_bad_verdicts(self):
        with self.assertRaises(ValueError):
            sc.analyse({"format": "other", "items": []})
        with self.assertRaises(ValueError):
            sc.analyse(labels(["maybe"]))
        with self.assertRaises(ValueError):
            sc.analyse(labels(["correct"]), {"packetSha256": "y"})

    def test_cli_never_prints_notes(self):
        tmp = HERE / "_test_labels.json"
        try:
            tmp.write_text(json.dumps(labels(["correct", "wrong"])))
            out = subprocess.run([sys.executable, "-B", str(HERE / "spot_check.py"), str(tmp)], capture_output=True, text=True, check=True).stdout
        finally:
            tmp.unlink(missing_ok=True)
        self.assertIn("strict error", out)
        self.assertNotIn("secret note", out)

    def test_cli_prints_the_answer_case_line_from_the_review_record(self):
        tmp = HERE / "_test_labels2.json"; rev = HERE / "_test_review.json"
        try:
            tmp.write_text(json.dumps(labels(["correct", "wrong", "correct"], ["retrieval", "retrieval", "answer"])))
            rev.write_text(json.dumps({"counts": {"nuggetCases": 174}, "reviewExport": {"flaggedCases": 73}}))
            out = subprocess.run([sys.executable, "-B", str(HERE / "spot_check.py"), str(tmp), "--review", str(rev)], capture_output=True, text=True, check=True).stdout
        finally:
            tmp.unlink(missing_ok=True); rev.unlink(missing_ok=True)
        self.assertIn("flagged 73 of 174", out)
        self.assertIn("error 0.420 [0.349, 0.494]", out)
        self.assertIn("1 answer or unanswerable items in the file are not used", out)


if __name__ == "__main__":
    unittest.main()
