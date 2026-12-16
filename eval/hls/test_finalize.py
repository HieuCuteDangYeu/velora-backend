"""Known-answer tests for finalize_logs.finalize and analyze.in_scope."""
import gzip
import json
import tempfile
import unittest
from pathlib import Path

import analyze as A
import finalize_logs as F


class Finalize(unittest.TestCase):
    def run_dir(self, rows):
        d = Path(tempfile.mkdtemp())
        (d / "sessions-seek.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
        return d

    def test_duplicates_keep_the_first_line_and_the_file_is_sorted_by_id(self):
        d = self.run_dir([{"id": "b", "v": 1}, {"id": "a", "v": 2}, {"id": "b", "v": 3}, {"id": "c", "v": 4}])
        out = F.finalize(d)
        self.assertEqual(out["seek"], {"lines": 4, "unique": 3, "duplicatesDropped": 1, "gzBytes": (d / "sessions-seek.jsonl.gz").stat().st_size})
        got = [json.loads(x) for x in gzip.decompress((d / "sessions-seek.jsonl.gz").read_bytes()).decode().splitlines()]
        self.assertEqual(got, [{"id": "a", "v": 2}, {"id": "b", "v": 1}, {"id": "c", "v": 4}])
        self.assertFalse((d / "sessions-seek.jsonl").exists())

    def test_same_input_gives_the_same_bytes(self):
        rows = [{"id": str(i), "v": i} for i in range(50)]
        a, b = self.run_dir(rows), self.run_dir(list(reversed(rows)))
        F.finalize(a), F.finalize(b)
        self.assertEqual((a / "sessions-seek.jsonl.gz").read_bytes(), (b / "sessions-seek.jsonl.gz").read_bytes())

    def test_keep_plain_leaves_the_source_file(self):
        d = self.run_dir([{"id": "a"}])
        F.finalize(d, keep_plain=True)
        self.assertTrue((d / "sessions-seek.jsonl").exists())


class Scope(unittest.TestCase):
    def test_scopes(self):
        lane = {"s1": "short", "s2": "short", "l1": "long"}
        nonzero = {"s2", "l1"}
        self.assertTrue(A.in_scope("s1", "all", lane, nonzero))
        self.assertTrue(A.in_scope("s1", "short", lane, nonzero))
        self.assertFalse(A.in_scope("s1", "long", lane, nonzero))
        self.assertFalse(A.in_scope("s1", "nonzero", lane, nonzero))
        self.assertTrue(A.in_scope("s2", "nonzero", lane, nonzero))
        self.assertTrue(A.in_scope("l1", "nonzero", lane, nonzero))


if __name__ == "__main__":
    unittest.main()
