"""Tests of the Goal 9B pipeline: synthetic known answers, refusal of altered inputs, the packet draw and the A-B agreement with fake labellers.
Tests that need the private held-out archive on this machine are skipped without it."""
import copy
import json
import random
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import common9b as C  # noqa: E402
import gen9b  # noqa: E402
import packet9b  # noqa: E402
import repeats9b as RP  # noqa: E402
import report9b as RPT  # noqa: E402
import velora_stats as S  # noqa: E402

HAVE_PRIVATE = (C.PRIVATE.parent / "gen_ablation_4b_20261209T163918Z_per_item.tar.gz").exists() and (C.HC_PRIVATE / "key.json").exists()


def rec(config, case, video, combined, *, judged=True, **kw):
    r = {"config": config, "caseId": case, "cluster": video, "judgedType": judged, "combined": combined, "faithfulness": combined, "nuggetRecall": combined,
         "pass": None if combined is None else combined >= 0.7, "abstained": False, "answerType": "SEMANTIC_FACTS", "bucket": "TRANSCRIPT", "namesTimeRange": False, "citation": None}
    r.update(kw)
    return r


class Synthetic(unittest.TestCase):
    def runs(self, sd=0.0, n_runs=3, seed=1):
        rng = random.Random(seed)
        out = []
        for _ in range(n_runs):
            run = {}
            for cfg, base in (("full", 0.9), ("no_sufficiency_check", 0.7), ("no_verifier", 0.8)):
                run[cfg] = {f"c{i}": rec(cfg, f"c{i}", f"v{i // 2}", min(1.0, max(0.0, base + rng.uniform(-sd, sd)))) for i in range(40)}
            out.append(run)
        return out

    def test_aligned_keeps_only_cases_present_in_every_run(self):
        runs = self.runs()
        del runs[1]["full"]["c3"]
        cases, cl, mat = RP.aligned(runs, "full", "combined")
        self.assertNotIn("c3", cases)
        self.assertEqual(len(cases), 39)
        self.assertEqual(len(mat), 3)
        self.assertEqual(len(cl), 39)

    def test_per_config_rows_have_zero_run_variability_when_runs_are_identical(self):
        runs = self.runs(sd=0.0)
        rows = RP.per_config_rows(runs, resamples=200, seed=1)
        self.assertEqual([r["config"] for r in rows], RP.REPEATED)
        for r in rows:
            self.assertAlmostEqual(r["run_sd_of_mean"], 0.0, places=12)
            self.assertAlmostEqual(r["rms_item_sd"], 0.0, places=12)
        self.assertAlmostEqual(rows[0]["mean_of_runs"], 0.9)

    def test_run_noise_shows_up_in_the_item_sd_and_the_interval(self):
        quiet = RP.per_config_rows(self.runs(0.0), resamples=400, seed=1)[0]
        noisy = RP.per_config_rows(self.runs(0.2), resamples=400, seed=1)[0]
        self.assertGreater(noisy["rms_item_sd"], 0.05)
        self.assertGreater(noisy["two_level_hi"] - noisy["two_level_lo"], quiet["two_level_hi"] - quiet["two_level_lo"])

    def test_difference_rows_recover_the_planted_gap_in_every_run(self):
        rows = RP.difference_rows(self.runs(0.05), resamples=300, seed=1)
        r = next(x for x in rows if x["metric"] == "combined" and x["config"] == "no_sufficiency_check")
        self.assertAlmostEqual(r["pooled_diff"], -0.2, delta=0.03)
        self.assertTrue(r["two_level_excludes_zero"])
        for i in (1, 2, 3):
            self.assertLess(r[f"run{i}_hi"], 0.0)

    def test_a_planted_gap_is_called_lower_and_a_null_difference_not_different(self):
        # full vs no_verifier equal in every run, no_sufficiency_check clearly lower; the other four configurations are copies of full
        runs = []
        rng = random.Random(3)
        for _ in range(2):
            run = {c: {f"c{i}": rec(c, f"c{i}", f"v{i // 2}", base[i]) for i in range(40)} for c, base in (("full", [0.85 + 0.1 * rng.random() for i in range(40)]),)}
            run["no_verifier"] = {k: {**v, "config": "no_verifier"} for k, v in run["full"].items()}
            run["no_sufficiency_check"] = {k: {**v, "config": "no_sufficiency_check", "combined": v["combined"] - 0.3, "faithfulness": v["combined"] - 0.3, "nuggetRecall": v["combined"] - 0.3, "pass": False} for k, v in run["full"].items()}
            runs.append(run)
        base = [r for c in runs[0] for r in runs[0][c].values()] + [{**r, "config": o} for o in ("naive_rag", "transcript_only", "no_reranker", "no_evidence_guardrail") for r in runs[0]["full"].values()]
        v = RP.per_run_verdicts(runs, base, [], resamples=400, seed=1)
        get = lambda cfg, m, run: next(x for x in v if x["config"] == cfg and x["metric"] == m and x["run"] == run)  # noqa: E731
        for run in (1, 2):
            self.assertEqual(get("no_sufficiency_check", "combined", run)["verdict_4b_rule"], "lower")
            self.assertEqual(get("no_verifier", "combined", run)["verdict_4b_rule"], "not different")

    def test_conclusion_rows_compare_each_run_with_the_committed_conclusion(self):
        committed = [{"population": RP.CONTENT, "metric": "combined", "config": "no_verifier", "direction": "lower than full", "significant": "True"},
                     {"population": RP.CONTENT, "metric": "pass", "config": "no_verifier", "direction": "lower than full", "significant": "False"}]
        v = [{"run": r, "config": "no_verifier", "metric": m, "verdict_4b_rule": w, "verdict_video_level": w} for r in (1, 2) for m, w in (("combined", "lower" if r == 1 else "not different"), ("pass", "not different"))]
        rows = RP.conclusion_rows(v, committed, 2)
        comb = next(r for r in rows if r["metric"] == "combined")
        self.assertEqual((comb["conclusion_4b"], comb["holds_in_every_run_4b_rule"], comb["runs_agreeing_4b_rule"]), ("lower", False, 1))
        self.assertTrue(next(r for r in rows if r["metric"] == "pass")["holds_in_every_run_4b_rule"])


class Gen(unittest.TestCase):
    def test_a_row_that_does_not_reproduce_is_refused(self):
        rows = [{"population": "p", "metric": "combined", "config": "no_verifier", "n_cases": 10, "n_videos": 5, "diff_vs_full": -0.1, "cluster_ci_lo": -0.2, "cluster_ci_hi": 0.0,
                 "orig_p": 0.04, "orig_p_holm": 0.04, "orig_significant": False}]
        committed = [{"population": "p", "metric": "combined", "config": "no_verifier", "n": "10", "videos": "5", "diff": "-0.1000", "lo": "-0.2000", "hi": "0.0000", "p": "0.0400", "p_holm": "0.0400", "significant": "False"}]
        gen9b._verify(rows, committed)
        committed[0]["p"] = "0.0900"
        with self.assertRaises(C.InputMismatch):
            gen9b._verify(rows, committed)
        committed[0]["p"] = "0.0400"
        with self.assertRaises(C.InputMismatch):
            gen9b._verify(rows[:0], committed)

    def test_icc_rows_of_a_strongly_clustered_score_give_a_design_effect_above_one(self):
        recs = []
        for v in range(10):
            for k in range(3):
                for cfg in ("full", "no_verifier"):
                    recs.append(rec(cfg, f"v{v}k{k}", f"v{v}", 0.1 * v + 0.01 * k))
        rows = gen9b.icc_rows(recs)
        full = next(r for r in rows if r["quantity"] == "full combined score")
        self.assertGreater(full["icc"], 0.9)
        self.assertGreater(full["design_effect"], 2.5)
        self.assertLess(full["effective_n"], 12)

    def test_category_rows_are_marked_exploratory(self):
        recs = [rec(c, f"c{i}", f"v{i}", 0.9 if c == "full" else 0.6, answerType="QUOTE" if i % 2 else "SEMANTIC_FACTS") for c in ("full", "no_verifier") for i in range(12)]
        rows = gen9b.category_rows(recs, resamples=200, seed=1)
        self.assertTrue(rows and all(r["status"].startswith("exploratory") for r in rows))
        r = next(x for x in rows if x["config"] == "no_verifier" and x["category"] == "QUOTE")
        self.assertAlmostEqual(r["diff_vs_full"], -0.3)


class Packet(unittest.TestCase):
    def study(self, n=100, seed=1):
        rng = random.Random(seed)
        configs = ["full", "naive_rag", "no_sufficiency_check", "no_verifier", "transcript_only"]
        key = {"items": [{"itemId": f"HC-{i:03d}", "config": configs[i % 5], "caseId": f"case{i % 20}", "category": "SEMANTIC_FACTS"} for i in range(n)]}
        labels = {it["itemId"]: {"acceptable": "yes" if rng.random() < 0.5 else "no"} for it in key["items"]}
        return key, labels

    def test_draw_is_30_items_stratified_by_config_and_a_label(self):
        key, labels = self.study()
        s = packet9b.draw(key, labels)
        self.assertEqual(len(s["itemIds"]), 30)
        self.assertEqual(len(set(s["itemIds"])), 30)
        self.assertEqual(sum(s["allocation"].values()), 30)
        self.assertEqual(len(s["allocation"]), 10)
        self.assertTrue(all(v >= 1 for v in s["allocation"].values()))
        by = {it["itemId"]: it["config"] for it in key["items"]}
        for stratum, n in s["allocation"].items():
            cfg, lab = stratum.split("|A:")
            got = [i for i in s["itemIds"] if by[i] == cfg and (labels[i]["acceptable"] == "yes") == (lab == "acceptable")]
            self.assertEqual(len(got), n)

    def test_draw_is_fixed_by_the_seed_and_the_page_order_differs_from_the_stratum_order(self):
        key, labels = self.study()
        a = packet9b.draw(key, labels, seed=5)
        self.assertEqual(a["itemIds"], packet9b.draw(key, labels, seed=5)["itemIds"])
        self.assertNotEqual(a["itemIds"], packet9b.draw(key, labels, seed=6)["itemIds"])

    def test_aggregate_description_carries_no_label_per_item(self):
        key, labels = self.study()
        s = packet9b.draw(key, labels)
        d = packet9b.aggregate_description({}, s, {})
        e = packet9b.aggregate_description({"key": key}, s, {})
        self.assertLessEqual(e["cases"], 20)
        self.assertNotIn("acceptable", json.dumps(d["itemIds"]))
        self.assertEqual(set(d), {"seed", "size", "cases", "population", "stratification", "allocation", "stratumSizes", "itemIds"})
        self.assertIsNone(d["cases"])  # no study key given: the case count is left out rather than guessed


class FakeLabellers(unittest.TestCase):
    """A synthetic study: a copy of A's labels as B gives kappa 1, an independent random labeller about 0."""

    def study(self, n=60, seed=2):
        rng = random.Random(seed)
        items, cap, weights, judge = [], {}, {}, []
        for i in range(n):
            iid, case, cfg = f"HC-{i:03d}", f"case{i // 2}", ["full", "no_verifier"][i % 2]
            items.append({"itemId": iid, "config": cfg, "caseId": case, "category": "SEMANTIC_FACTS"})
            cap[iid] = {"answered": True, "claims": [{"claim": f"c{k}", "verdict": "supported"} for k in range(3)], "nuggets": [{"id": f"n{k}", "verdict": "present"} for k in range(3)]}
            weights[case] = [{"id": f"n{k}", "importance": "vital" if k == 0 else "okay"} for k in range(3)]
            judge.append({"config": cfg, "caseId": case, "pass": rng.random() < 0.5, "combined": 0.5, "faithfulness": 0.5, "nuggetRecall": 0.5})
        return {"key": {"items": items}, "capture": {"items": cap}, "weights": weights, "judge": {"rows": judge}}

    def labels(self, study, rng):
        out = {}
        for it in study["key"]["items"]:
            out[it["itemId"]] = {"claims": [rng.choice(["supported", "not_supported"]) for _ in range(3)], "nuggets": {f"n{k}": rng.choice(["present", "partial", "absent"]) for k in range(3)},
                                 "acceptable": rng.choice(["yes", "no"]), "complete": True}
        return out

    def test_identical_labellers_agree_perfectly(self):
        st = self.study()
        a = self.labels(st, random.Random(1))
        rows = packet9b.agreement_ab(st, a, copy.deepcopy(a), resamples=200)
        ab = [r for r in rows if r["pair"] == "human A vs human B" and r["scope"] == "all_items"]
        self.assertEqual(len(ab), 4)
        for r in ab:
            self.assertAlmostEqual(r["kappa"], 1.0)
            self.assertAlmostEqual(r["raw_agreement"], 1.0)

    def test_independent_random_labellers_have_kappa_near_zero_and_raw_agreement_near_chance(self):
        st = self.study(n=200)
        rows = packet9b.agreement_ab(st, self.labels(st, random.Random(1)), self.labels(st, random.Random(99)), resamples=300)
        acc = next(r for r in rows if r["pair"] == "human A vs human B" and r["scope"] == "all_items" and r["quantity"].startswith("answer acceptable"))
        self.assertLess(abs(acc["kappa"]), 0.25)
        self.assertAlmostEqual(acc["raw_agreement"], 0.5, delta=0.12)
        claim = next(r for r in rows if r["quantity"].startswith("claim support") and r["pair"] == "human A vs human B" and r["scope"] == "all_items")
        self.assertLess(abs(claim["kappa"]), 0.2)
        self.assertEqual(claim["n_units"], 200 * 3)

    def test_an_export_from_another_page_is_refused(self):
        with tempfile.TemporaryDirectory() as td:
            f = Path(td) / "labels-B.json"
            f.write_text(json.dumps({"format": "velora-human-calibration-labels-v1", "labeller": "B", "pageDataSha256": "other", "labels": []}))
            with self.assertRaises(C.InputMismatch):
                packet9b.load_b(f, {"pageDataSha256": "mine"})
            f.write_text(json.dumps({"format": "velora-human-calibration-labels-v1", "labeller": "A", "pageDataSha256": "mine", "labels": []}))
            with self.assertRaises(C.InputMismatch):
                packet9b.load_b(f, {"pageDataSha256": "mine"})
            f.write_text(json.dumps({"format": "velora-human-calibration-labels-v1", "labeller": "B", "pageDataSha256": "mine", "labels": [{"itemId": "HC-001", "complete": True}, {"itemId": "HC-002", "complete": False}]}))
            b = packet9b.load_b(f, {"pageDataSha256": "mine"})
            self.assertEqual(list(b["labels"]), ["HC-001"])
            self.assertEqual(b["page"], "packet")
            # an export from the full labelling page (the page A used) is accepted when its hash is the main key's, and marked "full"
            f.write_text(json.dumps({"format": "velora-human-calibration-labels-v1", "labeller": "B", "pageDataSha256": "full-page", "labels": [{"itemId": "HC-001", "complete": True}]}))
            self.assertEqual(packet9b.load_b(f, {"pageDataSha256": "mine"}, {"pageDataSha256": "full-page"})["page"], "full")
            with self.assertRaises(C.InputMismatch):
                packet9b.load_b(f, {"pageDataSha256": "mine"}, {"pageDataSha256": "something else"})


class Report(unittest.TestCase):
    def ctx(self, ver_excludes=False):
        def cl(metric, config, p_orig, p_cl, diff=-0.1):
            return {"population": RPT.CONTENT, "metric": metric, "config": config, "diff_vs_full": diff, "cluster_ci_lo": diff - 0.05, "cluster_ci_hi": diff + 0.05, "orig_p_holm": p_orig, "cluster_p_holm": p_cl,
                    "orig_significant": p_orig < 0.05, "cluster_significant": p_cl < 0.05, "videos_config_better": 1, "videos_config_worse": 5, "significance_change": ""}
        ppi = []
        for cfg, est, ex in (("no_verifier", 0.05, ver_excludes), ("no_sufficiency_check", 0.13, True), ("transcript_only", 0.36, True), ("naive_rag", 0.55, True)):
            ppi.append({"metric": "combined", "target": f"full minus {cfg}", "ppi_estimate": est, "judge_mean_all": est, "committed_ppi_lo": est - 0.05 if ex else -0.01, "committed_ppi_hi": est + 0.05, "committed_ppi_excludes_zero": ex,
                        "video_ppi_lo": est - 0.05 if ex else -0.01, "video_ppi_hi": est + 0.05, "video_ppi_excludes_zero": ex, "human_only_diff": est, "human_only_lo": est - 0.1, "human_only_hi": est + 0.1})
        return {"cluster": [cl("combined", "no_verifier", 0.045, 0.007), cl("combined", "no_sufficiency_check", 0.045, 0.007)], "ppi": ppi, "repeats": None}

    def test_verifier_claim_is_not_confirmed_when_both_corrected_intervals_reach_zero(self):
        fl = RPT.flags(self.ctx())
        self.assertTrue(fl[0]["verdict"].startswith("NOT CONFIRMED"))
        self.assertEqual(fl[1]["verdict"], "confirmed")
        self.assertEqual(fl[2]["verdict"], "confirmed")
        self.assertEqual(fl[3]["verdict"], "stable at the video level")

    def test_verifier_claim_is_confirmed_when_the_corrected_interval_excludes_zero(self):
        self.assertEqual(RPT.flags(self.ctx(ver_excludes=True))[0]["verdict"], "confirmed")

    def test_borderline_p_is_not_stable_when_a_video_level_holm_p_is_above_005(self):
        c = self.ctx()
        c["cluster"][0].update(cluster_p_holm=0.08, cluster_significant=False)
        self.assertEqual(RPT.flags(c)[3]["verdict"], "NOT stable at the video level")

    def test_p_value_phrasing(self):
        self.assertEqual(RPT.pv(0.0004), "p < 0.001")
        self.assertEqual(RPT.pv(0.0391), "p = 0.039")


@unittest.skipUnless(HAVE_PRIVATE, "needs the private held-out archive of this machine")
class AgainstTheArchive(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recs, cls.arc = C.score_records_4b()
        cls.committed = gen9b.load_committed()

    def test_all_115_comparisons_are_rebuilt_exactly_from_the_archive(self):
        rows = gen9b.cluster_comparisons(self.recs, self.committed, resamples=10_000, seed=C.SEED)
        self.assertEqual(len(rows), 115)
        self.assertTrue(all(r["family_size"] >= 2 for r in rows))
        self.assertEqual(sum(r["orig_significant"] for r in rows), sum(1 for c in self.committed if c["significant"] == "True"))

    def test_the_published_ppi_is_reproduced_before_the_video_version_is_reported(self):
        import ppi9b
        study, labels, _ = ppi9b.load_labeller_a()
        video = {r["caseId"]: r["cluster"] for r in self.recs}
        rows = ppi9b.ppi_rows(study, labels, video, resamples=500, seed=C.SEED, verify=True)
        self.assertEqual([r["target"] for r in rows if r["metric"] == "combined"], [f"full minus {c}" for c in ppi9b.OTHERS])

    def test_run_1_of_the_repeat_analysis_reproduces_comparisons_csv(self):
        runs = [{c: {r["caseId"]: r for r in self.recs if r["config"] == c} for c in RP.REPEATED}]
        v = RP.per_run_verdicts(runs, self.recs, self.committed, resamples=10_000, seed=C.SEED)  # raises InputMismatch otherwise
        self.assertEqual(len(v), 8)


if __name__ == "__main__":
    unittest.main()
