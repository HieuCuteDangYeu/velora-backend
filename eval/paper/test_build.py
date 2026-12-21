"""Tests of the paper build: sourced numbers, clipping, bold, registry refusals, the held-out scan."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import checks  # noqa: E402
import paperlib as P  # noqa: E402
import registry  # noqa: E402
from paperlib import CI, NA, Lab, Num, Registry, Table, BuildError  # noqa: E402


def reg():
    return Registry(runs={"r/1": {"lastCommit": "abc"}})


def num(v, rate=False, d=3, run="r/1", src="r/1/f.csv [x] c"):
    return Num(v, src, run, d, rate)


class Cells(unittest.TestCase):
    def table(self):
        return Table("TX", "cap", ["a", "b"], "lc", reg(), "note")

    def test_a_number_without_a_source_fails_the_build(self):
        t = self.table()
        with self.assertRaises(BuildError):
            t.add_row("k", [Lab("x"), num(0.5, src="")])

    def test_a_bare_string_or_float_is_not_a_cell(self):
        t = self.table()
        with self.assertRaises(BuildError):
            t.add_row("k", [Lab("x"), "0.5"])
        with self.assertRaises(BuildError):
            t.add_row("k2", [Lab("x"), 0.5])

    def test_a_number_from_an_unregistered_run_fails(self):
        t = self.table()
        with self.assertRaises(BuildError):
            t.add_row("k", [Lab("x"), num(0.5, run="r/2")])

    def test_unavailable_cell_needs_a_source(self):
        t = self.table()
        with self.assertRaises(BuildError):
            t.add_row("k", [Lab("x"), NA("not computed", "")])
        t.add_row("k2", [Lab("x"), NA("not computed", "r/1/f.csv no column")])

    def test_rate_intervals_are_clipped_to_the_unit_interval_and_bold_marks_significance(self):
        t = self.table()
        t.add_row("k", [Lab("x"), CI(num(0.95, True), num(0.91, True, 2), num(1.07, True, 2), bold=True, ci_digits=2)])
        out = t.latex()
        self.assertIn(r"\textbf{0.950 [0.91, 1.00]}", out)

    def test_a_non_rate_is_not_clipped(self):
        self.assertEqual(num(-0.2, False, 2).text(), "-0.20")
        self.assertEqual(num(1.2, True, 1).text(), "1.0")
        self.assertEqual(num(-0.2, True, 1).text(), "0.0")

    def test_labels_are_escaped_and_math_labels_are_not(self):
        t = self.table()
        t.add_row("k", [Lab("a_b & c"), Lab("$x$", True)])
        out = t.latex()
        self.assertIn(r"a\_b \& c", out)
        self.assertIn("$x$", out)

    def test_reusing_an_id_with_a_different_value_fails(self):
        r = reg()
        r.add("k", num(0.5))
        with self.assertRaises(BuildError):
            r.add("k", num(0.6))


class Sources(unittest.TestCase):
    def test_a_run_not_on_the_list_cannot_be_opened(self):
        with self.assertRaises(BuildError):
            P.Run("retrieval/20261207T191510Z", registry.load()["runs"])

    def test_the_registry_holds_exactly_the_listed_runs_and_they_verify(self):
        self.assertEqual(set(registry.load()["runs"]), set(registry.RUNS))
        self.assertEqual(registry.check(), [])

    def test_a_changed_run_is_detected(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td) / "run"; d.mkdir(); (d / "a.csv").write_text("x\n1\n")
            h1, _ = registry.tree_hash(d)
            (d / "a.csv").write_text("x\n2\n")
            h2, _ = registry.tree_hash(d)
            self.assertNotEqual(h1, h2)

    def test_registered_runs_without_a_manifest_are_the_five_known_ones(self):
        no = sorted(k for k, v in registry.load()["runs"].items() if v["registry_substitute"])
        self.assertEqual(len(no), 5)
        self.assertTrue(all(("5c" in k) or k.startswith("transcription/") for k in no))


class Leak(unittest.TestCase):
    def test_nugget_file_metadata_is_not_held_out_text(self):
        doc = {"status": "frozen", "model": "claude-haiku-4-5-20251001", "set": "heldout-v3-with-a-long-name", "cases": {"c1": {"question": "a held-out question about the opening of the box?", "nuggets": [{"text": "the narrator opens the box slowly"}]}}}
        got = checks.nugget_strings(doc)
        self.assertIn("a held-out question about the opening of the box?", got)
        self.assertNotIn("claude-haiku-4-5-20251001", got)
        self.assertNotIn("heldout-v3-with-a-long-name", got)

    def test_held_out_text_in_out_is_caught(self):
        secret = "a held-out question about the moment the narrator opens the box"
        with tempfile.TemporaryDirectory() as td:
            out = Path(td); (out / "x.md").write_text("notes: " + secret)
            with self.assertRaises(BuildError):
                checks.scan_for_heldout(out, [("ref", {secret})])
            (out / "x.md").write_text("notes: nothing here")
            rep = checks.scan_for_heldout(out, [("ref", {secret})])
            self.assertEqual(rep["mode"], "text scan")

    def test_an_unexpected_file_type_in_out_is_refused(self):
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "answers.txt").write_text("x")
            with self.assertRaises(BuildError):
                checks.scan_for_heldout(Path(td), [])

    def test_without_any_reference_text_the_scan_says_it_is_structural_only(self):
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "a.md").write_text("x")
            self.assertIn("structural", checks.scan_for_heldout(Path(td), [("ref", set())])["mode"])


class Committed(unittest.TestCase):
    def test_numbers_json_has_a_source_and_commit_for_every_number(self):
        n = json.loads((HERE / "out" / "numbers.json").read_text())["numbers"]
        self.assertGreater(len(n), 500)
        for k, v in n.items():
            self.assertTrue(v["source"] and v["run"] and v["commit"], k)


class GoalTen(unittest.TestCase):
    """Goals 9A and 9B folded into the build."""

    def test_the_new_runs_are_registered_with_run_time_manifests(self):
        reg = registry.load()["runs"]
        new = [k for k in reg if k.startswith(("stats-9a/", "stats-9b/"))]
        self.assertEqual(len(new), 7)  # six from Goals 9A and 9B plus the labeller B agreement run
        for k in new:
            self.assertFalse(reg[k]["registry_substitute"], k)
            self.assertTrue((registry.RESULTS / k / "manifest.json").is_file(), k)

    def test_no_per_item_files_of_the_repeated_replays_are_in_the_repository(self):
        for k in registry.load()["runs"]:
            if k.startswith("stats-9b/"):
                self.assertFalse((registry.RESULTS / k / "items").exists(), k)

    def test_the_baseline_findings_are_the_ones_the_update_compares_with(self):
        import hashlib
        import update
        self.assertEqual(hashlib.sha256(update.BASELINE.read_bytes()).hexdigest(), update.BASELINE_SHA256)

    def test_the_new_tables_and_figures_are_written(self):
        t = HERE / "out" / "tables"
        for n in ("T1B_test_videos", "T1B_all_videos", "T3B_differences", "T3C_repeats", "T5B_paired_shifts", "T5C_paired_indexing", "T6C_zero_events", "T8A_cost_model", "T8B_power"):
            self.assertTrue((t / f"{n}.tex").is_file(), n)
        for n in ("fig_reranker_per_video", "fig_cost_model"):
            self.assertTrue((HERE / "out" / "figures" / f"{n}.pdf").is_file(), n)

    def test_labeller_b_rows_are_in_t4b(self):
        t4b = (HERE / "out" / "tables" / "T4B_judge_agreement.tex").read_text()
        self.assertNotIn("pending", t4b)
        self.assertIn("Human A against human B", t4b)
        self.assertIn("Human B against the judge", t4b)

    def test_findings_no_longer_call_the_reranker_the_only_significant_component(self):
        f = (HERE / "out" / "FINDINGS.md").read_text()
        self.assertNotIn("is the only switchable retrieval component whose removal significantly hurts", f)
        self.assertIn("not the only component with a significant effect", f)
        self.assertIn("with videos as the unit", f)
        self.assertIn("never triggered", f)

    def test_the_update_lists_old_and_new_and_paste_ready_sentences(self):
        u = (HERE / "out" / "PAPER-UPDATE.md").read_text()
        self.assertIn("## Old -> new", u)
        self.assertGreaterEqual(u.count("\n| "), 35)
        for h in ("**Abstract.**", "**Limitations.**", "**Conclusion.**"):
            self.assertIn(h, u)
        self.assertEqual(sum(1 for ln in u.splitlines() if ln.startswith("**RQ ")), 6)

    def test_human_human_rows_read_agreement_from_a_registered_export_run(self):
        import tables_b
        reg_ = Registry(runs={"stats-9b/ab": {"lastCommit": "abc"}})
        rows = []
        for q, _ in tables_b.HH_QUANTITIES:
            rows.append({"pair": "human A vs human B", "quantity": q, "scope": "all_items", "kappa": "0.61", "kappa_lo": "0.40", "kappa_hi": "0.80", "raw_agreement": "0.82"})

        class FakeRun:
            rel = "stats-9b/ab"

            def csv(self, fname):
                return P.Rows(self, fname, rows)

        t = Table("TX", "cap", ["a", "b", "c"], "lcc", reg_, "note")
        tables_b._human_human_rows(t, {"s9b_ab": FakeRun()})
        out = t.latex()
        self.assertIn("0.61 [0.40, 0.80]", out)
        self.assertNotIn("pending", out)


class GoalEleven(unittest.TestCase):
    """HLS tables, figure, validation and the registered run (Goal 11)."""
    RUN = "hls/20261216T1745Z"

    def test_the_hls_run_is_registered_with_a_manifest_and_the_test_copies_are_gone(self):
        self.assertIn(self.RUN, registry.load()["runs"])
        m = json.loads((registry.RESULTS / self.RUN / "manifest.json").read_text())
        for k in ("commit", "tools", "ladder", "networkProfiles", "seeds", "players"):
            self.assertIn(k, m)
        self.assertTrue(m["videos"]["testCopiesDeleted"])
        self.assertEqual(m["segmentLengthsSeconds"], [1, 2, 4, 6])

    def test_the_tables_and_the_figure_are_written(self):
        t = HERE / "out" / "tables"
        for n in ("T9_seeking", "T10_segment_tradeoff", "T10B_segment_tests", "T10C_segment_cost", "T11_abr", "T11B_abr_app_buffer", "T11C_abr_tests", "T11V_validation", "T11W_validation_segments"):
            self.assertTrue((t / f"{n}.tex").is_file(), n)
        self.assertTrue((HERE / "out" / "figures" / "fig_seek_vs_segment.pdf").is_file())

    def test_a_t9_cell_is_the_csv_median_in_seconds(self):
        import csv
        run = registry.RESULTS / self.RUN
        with open(run / "seek_summary.csv", newline="") as f:
            row = next(r for r in csv.DictReader(f)
                       if (r["variant"], r["lane"], r["segmentSeconds"], r["profile"], r["mode"], r["metric"]) == ("low", "short", "2", "c3", "exact", "seekToFrameMs"))
        printed = f"{float(row['median']) / 1000:.2f}"
        self.assertIn(printed, (HERE / "out" / "tables" / "T9_seeking.tex").read_text())
        nums = json.loads((HERE / "out" / "numbers.json").read_text())["numbers"]
        hits = [k for k, v in nums.items() if k.startswith("T9.") and "seek_summary.csv" in v["source"] and "variant=low,lane=short,segmentSeconds=2,profile=c3,mode=exact,metric=seekToFrameMs" in v["source"] and v["source"].endswith(" median / 1000")]
        self.assertTrue(hits)

    def test_the_update_has_an_hls_section_with_the_three_additions(self):
        u = (HERE / "out" / "PAPER-UPDATE.md").read_text()
        self.assertIn("## HLS experiments (Goal 11): what to add", u)
        for h in ("### Section 3.1 (system description): add", "### New subsection: RQ5", "### Limitations: add"):
            self.assertIn(h, u)

    def test_hls_sentences_state_that_the_proxy_overstates_the_effect(self):
        u = (HERE / "out" / "PAPER-UPDATE.md").read_text()
        self.assertIn("over-states its size", u)
        self.assertIn("iOS (AVPlayer) was not measured", u)

    def test_the_session_logs_are_committed_compressed_and_without_plain_copies(self):
        run = registry.RESULTS / self.RUN
        for k in ("seek", "start", "abr"):
            self.assertTrue((run / f"sessions-{k}.jsonl.gz").is_file())
            self.assertFalse((run / f"sessions-{k}.jsonl").exists())


class ModelsGoal12(unittest.TestCase):
    """Goal 12: the audit, the answer-model replay and the retrieval-model comparison (tables, registered runs, no held-out text)."""
    RUNS = ("models/20261217T0030Z", "models/20261217T0430Z-answers", "models/20261217T0130Z-retrieval")

    def test_the_runs_are_registered_with_run_time_manifests_and_no_per_item_folders(self):
        reg = registry.load()["runs"]
        for k in self.RUNS:
            self.assertIn(k, reg)
            self.assertFalse(reg[k]["registry_substitute"], k)
            self.assertTrue((registry.RESULTS / k / "manifest.json").is_file(), k)
            self.assertFalse((registry.RESULTS / k / "items").exists(), k)

    def test_no_held_out_text_in_the_committed_run_folders(self):
        import gzip
        refs = checks.heldout_references()
        hits = []
        for k in self.RUNS:
            for p in sorted((registry.RESULTS / k).rglob("*")):
                if not p.is_file():
                    continue
                text = gzip.open(p, "rt").read() if p.suffix == ".gz" else p.read_text()
                for name, strs in refs:
                    hits += [f"{p.name}: {name}" for x in strs if x in text]
        self.assertEqual(hits, [])

    def test_the_tables_are_written(self):
        t = HERE / "out" / "tables"
        for n in ("T12_answer_models", "T12B_answer_model_tests", "T12C_sufficiency", "T12D_development_comparisons", "T13_retrieval_models", "T13B_retrieval_model_tests", "T13C_retrieval_model_cost"):
            self.assertTrue((t / f"{n}.tex").is_file(), n)

    def test_a_t13_cell_is_the_csv_mean(self):
        import csv
        with open(registry.RESULTS / "models/20261217T0130Z-retrieval" / "arms.csv", newline="") as f:
            row = next(r for r in csv.DictReader(f) if (r["ranking"], r["scope"], r["metric"]) == ("dense_bge_m3", "whole", "MRR"))
        self.assertIn(f"{float(row['mean']):.3f}", (HERE / "out" / "tables" / "T13_retrieval_models.tex").read_text())

    def test_the_update_has_the_models_section_with_the_corrections_and_the_honest_sentence(self):
        u = (HERE / "out" / "PAPER-UPDATE.md").read_text()
        self.assertIn("## Model choices (Goal 12): what to add", u)
        self.assertIn("two requests at once", u)
        self.assertIn("we treat them as development history", u)
        for h in ("### Answer models (T12, T12B, T12C)", "### Embedding and reranker models (T13, T13B, T13C)", "### The development comparisons (T12D)"):
            self.assertIn(h, u)

    def test_every_answer_arm_has_all_cases_and_no_hosted_fallbacks(self):
        import csv
        with open(registry.RESULTS / "models/20261217T0430Z-answers" / "answer_cells.csv", newline="") as f:
            cells = list(csv.DictReader(f))
        self.assertEqual(len(cells), 8)
        for r in cells:
            self.assertEqual((r["cases"], r["not_ok"], r["hosted_fallbacks"]), ("92", "0", "0"), r["arm"] + r["config"])


if __name__ == "__main__":
    unittest.main()
