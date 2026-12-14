"""Tests of the human-calibration analysis on SYNTHETIC studies (no held-out text anywhere).

    python3 -m unittest discover -s eval/human_calibration -p 'test_*.py'

A fake labeller that copies the judge must give kappa near 1; one that answers at random must give kappa near 0.
"""
import json
import random
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import analyze as A  # noqa: E402

CONFIGS = ["full", "no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"]
P_SUPPORTED = {"full": 0.92, "no_verifier": 0.75, "no_sufficiency_check": 0.8, "transcript_only": 0.6, "naive_rag": 0.3}
P_PRESENT = {"full": 0.8, "no_verifier": 0.7, "no_sufficiency_check": 0.65, "transcript_only": 0.45, "naive_rag": 0.25}
P_ABSTAIN = {"full": 0.0, "no_verifier": 0.0, "no_sufficiency_check": 0.0, "transcript_only": 0.35, "naive_rag": 0.0}
CATEGORIES = ["SEMANTIC_FACTS", "SCENE_DESCRIPTION", "MULTIMODAL_FACTS", "QUOTE"]
PAGE_SHA = "p" * 64


def make_study(seed=1, cases=68, sampled=20):
    """Judge verdicts for `cases` x 5 configs; the first `sampled` cases are the labelled ones. Saved records and the capture agree."""
    rng = random.Random(seed)
    rows, capture, weights, items = [], {}, {}, []
    case_ids = [f"case-{i:03d}" for i in range(cases)]
    for ci, case in enumerate(case_ids):
        weights[case] = [{"id": f"n{j + 1}", "importance": rng.choice(["vital", "okay"])} for j in range(rng.randint(2, 4))]
    k = 0
    for cfg in CONFIGS:
        for ci, case in enumerate(case_ids):
            answered = rng.random() >= P_ABSTAIN[cfg]
            claims = [{"claim": f"synthetic claim {cfg} {ci} {j}", "verdict": "supported" if rng.random() < P_SUPPORTED[cfg] else "not_supported"} for j in range(rng.randint(2, 5))] if answered else []
            nuggets = [{"id": n["id"], "verdict": rng.choices(["present", "partial", "absent"], [P_PRESENT[cfg], 0.15, 1 - P_PRESENT[cfg] - 0.15])[0]} for n in weights[case]] if answered else []
            verdicts = {n["id"]: n["verdict"] for n in nuggets}
            if answered:
                faith = sum(c["verdict"] == "supported" for c in claims) / len(claims)
                recall = A.recall_of(verdicts, weights[case])
                combined = (faith + recall) / 2
            else:
                faith, recall, combined = None, 0.0, 0.0
            rows.append({"config": cfg, "caseId": case, "answerType": CATEGORIES[ci % 4], "abstained": not answered, "faithfulness": faith, "nuggetRecall": recall,
                         "combined": combined, "pass": combined >= 0.7, "rejudged": False, "claims": len(claims), "nuggetCounts": None})
            if ci < sampled:
                k += 1
                iid = f"HC-{k:03d}"
                items.append({"itemId": iid, "config": cfg, "caseId": case, "category": CATEGORIES[ci % 4]})
                capture[iid] = {"id": f"{cfg}|{case}", "answered": answered, "claims": claims, "nuggets": nuggets}
    rng.shuffle(items)
    key = {"seed": 1, "sampleSha256": "s", "items": items, "pageDataSha256": PAGE_SHA, "pageSha256": "x"}
    return {"key": key, "capture": {"items": capture, "reproduction": {"answered": 1}}, "judge": {"judgeRun": "synthetic", "rows": rows}, "weights": weights}


def judge_copy_labels(study, labeller="J"):
    """A labeller who agrees with the judge on every decision."""
    by = {r["config"] + "|" + r["caseId"]: r for r in study["judge"]["rows"]}
    labels = []
    for it in study["key"]["items"]:
        cap = study["capture"]["items"][it["itemId"]]
        rec = by[f"{it['config']}|{it['caseId']}"]
        labels.append({"itemId": it["itemId"], "claims": [c["verdict"] for c in cap.get("claims", [])],
                       "nuggets": {n["id"]: n["verdict"] for n in cap.get("nuggets", [])} if cap["answered"] else {n["id"]: "absent" for n in study["weights"][it["caseId"]]},
                       "acceptable": "yes" if rec["pass"] else "no", "claimSplitWrong": False, "citationWindowWrong": False, "note": "", "complete": True})
    return export(labeller, labels)


def random_labels(study, labeller="R", seed=7):
    rng = random.Random(seed)
    labels = []
    for it in study["key"]["items"]:
        cap = study["capture"]["items"][it["itemId"]]
        labels.append({"itemId": it["itemId"], "claims": [rng.choice(["supported", "not_supported"]) for _ in cap.get("claims", [])],
                       "nuggets": {n["id"]: rng.choice(A.LEVELS) for n in study["weights"][it["caseId"]]},
                       "acceptable": rng.choice(["yes", "no"]), "claimSplitWrong": rng.random() < 0.1, "citationWindowWrong": rng.random() < 0.1, "note": "", "complete": True})
    return export(labeller, labels)


def export(labeller, labels):
    return {"format": "velora-human-calibration-labels-v1", "labeller": labeller, "pageDataSha256": PAGE_SHA, "labels": labels, "items": len(labels)}


def write_study(root: Path, study, label_docs):
    (root / "labels").mkdir()
    for name, doc in label_docs.items():
        (root / "labels" / f"labels-{name}.json").write_text(json.dumps(doc))
    for name, obj in (("key", study["key"]), ("capture", study["capture"]), ("judge_records", study["judge"]), ("nugget_weights", study["weights"])):
        (root / f"{name}.json").write_text(json.dumps(obj))
    (root / "sample.json").write_text(json.dumps({"seed": 1}))


def analyse(study, docs):
    labels = {d["labeller"]: {"file": f"labels-{d['labeller']}.json", "sha256": "0", "labels": {x["itemId"]: x for x in d["labels"] if x["complete"]}, "complete": len(d["labels"]), "items": len(d["labels"])} for d in docs}
    return A.run_analysis(study, labels)


def row(res, pair, quantity, scope="all_items"):
    return next(r for r in res["agreement"] if r["pair"] == pair and r["quantity"] == quantity and r["scope"] == scope)


class FakeLabellers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.study = make_study()
        cls.copy = judge_copy_labels(cls.study)
        cls.rand = random_labels(cls.study)
        cls.res = analyse(cls.study, [cls.copy, cls.rand])

    def test_a_labeller_who_copies_the_judge_gets_kappa_near_one(self):
        for q in ("answer acceptable (human yes/no) vs judge pass", "pass derived from human scores (combined >= 0.7) vs judge pass",
                  "claim support (supported / not supported)", "nugget presence (absent < partial < present)"):
            r = row(self.res, "human J vs judge", q)
            self.assertGreater(r["kappa"], 0.99, q)
            self.assertAlmostEqual(r["raw_agreement"], 1.0, msg=q)

    def test_a_random_labeller_gets_kappa_near_zero(self):
        for q in ("answer acceptable (human yes/no) vs judge pass", "claim support (supported / not supported)", "nugget presence (absent < partial < present)"):
            r = row(self.res, "human R vs judge", q)
            self.assertLess(abs(r["kappa"]), 0.2, q)
            self.assertLess(r["kappa_lo"], 0.2, q)
            self.assertGreater(r["kappa_hi"], -0.2, q)

    def test_human_human_agreement_between_copy_and_random_is_near_zero(self):
        r = row(self.res, "human J vs human R", "claim support (supported / not supported)")
        self.assertLess(abs(r["kappa"]), 0.2)

    def test_the_copy_has_no_judge_bias_and_the_random_labeller_has_some(self):
        copy = next(r for r in self.res["scores"] if r["human"] == "J" and r["config"] == "all configs")
        self.assertAlmostEqual(copy["bias_combined"], 0.0, places=9)
        self.assertGreater(copy["spearman_combined"], 0.99)
        rnd = next(r for r in self.res["scores"] if r["human"] == "R" and r["config"] == "all configs")
        self.assertLess(abs(rnd["spearman_combined"]), 0.5)

    def test_ppi_of_the_copy_equals_the_judge_mean_with_no_correction(self):
        for r in self.res["ppi"]:
            if r["human"] == "J" and r["metric"] == "combined" and r["target"] == "full":
                self.assertAlmostEqual(r["rectifier_human_minus_judge"], 0.0, places=9)
                self.assertAlmostEqual(r["ppi_estimate"], r["judge_mean_all"], places=9)
                self.assertEqual((r["n_unlabelled"], r["n_labelled"]), (68, 20))
                return
        self.fail("no PPI row for the full configuration")

    def test_ranking_of_the_copy_matches_the_judge_exactly(self):
        tau = next(r for r in self.res["ranking"] if r["human"] == "J" and r["kind"] == "kendall_tau_b")
        self.assertAlmostEqual(tau["tau"], 1.0)
        same = next(r for r in self.res["ranking"] if r["human"] == "J" and r["kind"] == "pairs_same_sign")
        self.assertEqual(same["same_sign_pairs"], same["pairs"])

    def test_the_copy_has_no_pass_fail_disagreements(self):
        self.assertEqual([d for d in self.res["disagreements"] if d["labeller"] == "J"], [])
        rnd = [d for d in self.res["disagreements"] if d["labeller"] == "R"]
        self.assertGreater(len(rnd), 20)
        self.assertTrue({d["tag"] for d in rnd} <= {"judge too strict", "judge too lenient", "claim-split problem", "citation-window problem"})

    def test_the_consensus_source_exists_for_two_labellers(self):
        self.assertIn("mean of labellers", self.res["sources"])


class OneLabeller(unittest.TestCase):
    def test_runs_with_labeller_a_only_and_says_human_human_is_missing(self):
        study = make_study(seed=3)
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "private"; root.mkdir()
            write_study(root, study, {"A": judge_copy_labels(study, "A")})
            out = Path(d) / "out"
            A.main(["--private-dir", str(root), "--labels-dir", str(root / "labels"), "--out", str(out), "--sample", str(root / "sample.json"), "--juror-summary", str(Path(d) / "none.json")])
            for name in ("agreement.csv", "scores_by_config.csv", "ppi.csv", "ranking.csv", "disagreements.csv", "manifest.json", "NOTES.md"):
                self.assertTrue((out / name).exists(), name)
            self.assertIn("Human-human agreement is missing", (out / "NOTES.md").read_text())
            self.assertEqual(json.loads((out / "manifest.json").read_text())["humanHumanAgreement"], "missing: only one labeller")
            self.assertNotIn("human A vs human", (out / "agreement.csv").read_text())

    def test_incomplete_items_are_left_out_and_counted(self):
        study = make_study(seed=4)
        doc = judge_copy_labels(study, "A")
        for x in doc["labels"][:10]:
            x["complete"] = False
        res = analyse(study, [doc])
        r = row(res, "human A vs judge", "answer acceptable (human yes/no) vs judge pass")
        self.assertEqual(r["n_units"], 90)

    def test_wrong_page_version_is_refused(self):
        study = make_study(seed=5)
        doc = judge_copy_labels(study, "A"); doc["pageDataSha256"] = "other"
        with tempfile.TemporaryDirectory() as d:
            root = Path(d); (root / "labels").mkdir(); (root / "labels" / "labels-A.json").write_text(json.dumps(doc))
            with self.assertRaises(SystemExit):
                A.load_labels(root / "labels", study["key"])


class LabellerWording(unittest.TestCase):
    def test_one_labeller_is_the_author_alone_and_two_are_the_author_and_a_classmate(self):
        one = A.labeller_limitation({"A": {}})
        self.assertIn("one labeller (A), who is the author", one)
        self.assertNotIn("classmate", one)
        self.assertIn("No second labeller was run", one)
        self.assertIn("author and a classmate", A.labeller_limitation({"A": {}, "B": {}}))


class SeveralExports(unittest.TestCase):
    def test_the_newest_export_of_a_labeller_wins_and_the_rest_are_listed(self):
        study = make_study(seed=6)
        old = judge_copy_labels(study, "A"); old["exportedAt"] = "2026-12-15T10:00:00Z"
        for x in old["labels"][50:]:
            x["complete"] = False
        new = judge_copy_labels(study, "A"); new["exportedAt"] = "2026-12-16T10:00:00Z"
        with tempfile.TemporaryDirectory() as d:
            ld = Path(d); (ld / "labels-A.json").write_text(json.dumps(old)); (ld / "labels-A (1).json").write_text(json.dumps(new))
            got = A.load_labels(ld, study["key"])
        self.assertEqual(got["A"]["file"], "labels-A (1).json")
        self.assertEqual(got["A"]["complete"], 100)
        self.assertEqual([x["file"] for x in got["A"]["ignored"]], ["labels-A.json"])


class LeakCheck(unittest.TestCase):
    def test_held_out_text_in_an_output_file_stops_the_run(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "p"; root.mkdir(); out = Path(d) / "o"; out.mkdir()
            secret = "The speaker asked a guard about the old owner and got solid leads."
            (root / "items.json").write_text(json.dumps({"items": [{"question": "q", "answer": secret, "claims": [], "nuggets": []}]}))
            (out / "NOTES.md").write_text("ok text\n")
            self.assertEqual(A.leak_check(out, root), 1)
            (out / "NOTES.md").write_text(f"oops {secret}\n")
            with self.assertRaises(SystemExit):
                A.leak_check(out, root)


class ScoreRules(unittest.TestCase):
    def test_recall_weights_and_credit(self):
        w = [{"id": "n1", "importance": "vital"}, {"id": "n2", "importance": "okay"}]
        self.assertAlmostEqual(A.recall_of({"n1": "present", "n2": "absent"}, w), 2 / 3)
        self.assertAlmostEqual(A.recall_of({"n1": "partial", "n2": "present"}, w), (1 + 1) / 3)

    def test_combined_uses_the_parts_that_exist(self):
        self.assertEqual(A.combine(None, 0.5), 0.5)
        self.assertEqual(A.combine(1.0, 0.5), 0.75)


if __name__ == "__main__":
    unittest.main()
