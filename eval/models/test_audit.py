import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audit  # noqa: E402
import audit_lib  # noqa: E402


class Router(unittest.TestCase):
    def test_exact_mcnemar_known_values(self):
        self.assertAlmostEqual(audit.mcnemar_exact(12, 0), 2 / 2 ** 12)
        self.assertAlmostEqual(audit.mcnemar_exact(5, 5), 1.0)
        self.assertAlmostEqual(audit.mcnemar_exact(3, 0), 0.25)
        self.assertEqual(audit.mcnemar_exact(0, 0), 1.0)

    def test_bounds_use_only_feasible_pairings(self):
        r = audit.router_bounds()[0]  # 79 rows, A caught 76, B caught 64: B-only can be 0..3
        self.assertEqual(r["feasible_b_only_range"], "0-3")
        self.assertAlmostEqual(r["p_min"], audit.mcnemar_exact(12, 0))
        self.assertAlmostEqual(r["p_max"], audit.mcnemar_exact(15, 3))
        self.assertLess(r["p_max"], 0.01)  # the direction survives every possible pairing


class Paired(unittest.TestCase):
    def rows(self, vals, videos):
        return {str(i): {"video": v, "factual": x, "type": "detail", "split": "dev"} for i, (x, v) in enumerate(zip(vals, videos))}

    def test_paired_difference_and_common_rows_only(self):
        a = self.rows([1.0, 1.0, 0.5, 0.0], ["v1", "v1", "v2", "v2"])
        b = self.rows([0.0, 1.0, 0.5], ["v1", "v1", "v2"])  # row 3 only in a
        r = audit_lib.paired(a, b)
        self.assertEqual(r["n"], 3)
        self.assertAlmostEqual(r["diff"], 1 / 3)


if __name__ == "__main__":
    unittest.main()
