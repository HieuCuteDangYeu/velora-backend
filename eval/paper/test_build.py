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


if __name__ == "__main__":
    unittest.main()
