import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import answer_models as A  # noqa: E402


def row(arm, cid, cluster, combined, abstained=0, config="full", atype="SEMANTIC_FACTS", judged=1, lat=1000.0):
    return {"arm": arm, "config": config, "caseId": cid, "cluster": cluster, "answerType": atype, "bucket": "TRANSCRIPT", "status": "ok", "judged": judged, "combined": combined,
            "pass": None, "faithfulness": 1.0, "nuggetRecall": combined, "abstained": abstained, "degraded": 0, "latencyMs": lat, "draftMs": 0.0, "answerChars": 300, "hostedCalls": 0,
            "promptTokens": 0, "completionTokens": 0, "neurons": 0, "fallbacks": 0, "emptyContent": 0}


class Cost(unittest.TestCase):
    def test_token_price_known_answer(self):
        # 1,000,000 prompt + 1,000,000 completion tokens of Llama 3.3 70B: 0.293 + 2.253 USD
        self.assertAlmostEqual(A.cost_usd("@cf/meta/llama-3.3-70b-instruct-fp8-fast", 1e6, 1e6), 2.546)
        self.assertEqual(A.cost_usd(None, 1e6, 1e6), 0.0)  # local model: no list price

    def test_neuron_and_token_prices_agree_to_a_rounding(self):
        # the page lists 26668 neurons per M input and 204805 per M output for the 70B model
        neurons = 26668 + 204805
        self.assertAlmostEqual(neurons / 1000 * A.USD_PER_1000_NEURONS, A.cost_usd("@cf/meta/llama-3.3-70b-instruct-fp8-fast", 1e6, 1e6), places=2)


class ArmCost(unittest.TestCase):
    def test_per_case_and_per_drafted_answer(self):
        a = row("x", "c1", "v1", 1.0)
        a.update(hostedCalls=2, promptTokens=1_000_000, completionTokens=1_000_000, neurons=231473.0)
        b = row("x", "c2", "v1", 0.0, abstained=1)  # refused: no hosted call, no tokens
        c = A.arm_cost([a, b], "@cf/meta/llama-3.3-70b-instruct-fp8-fast")
        self.assertEqual(c["drafted_answers"], 1)
        self.assertAlmostEqual(c["usd_per_1000_answers_by_tokens"], 2.546 * 1000)  # one drafted answer costs 2.546 USD of tokens
        self.assertAlmostEqual(c["usd_per_1000_by_tokens"], 2.546 * 1000 / 2)  # spread over both cases
        self.assertAlmostEqual(c["usd_per_1000_answers_by_neurons"], 231473.0 / 1000 * 0.011 * 1000)


class Metrics(unittest.TestCase):
    def test_cell_metrics_known_answer(self):
        rows = [row("a", "c1", "v1", 1.0), row("a", "c2", "v1", 0.5), row("a", "c3", "v2", 0.0, abstained=1),
                row("a", "x1", "v3", None, abstained=1, atype="ABSTENTION", judged=0), row("a", "x2", "v3", None, abstained=0, atype="ABSTENTION", judged=0)]
        m = A.cell_metrics(rows)
        self.assertAlmostEqual(m["combined"], 0.5)
        self.assertAlmostEqual(m["false_abstention"], 1 / 3)
        self.assertAlmostEqual(m["abstention_recall"], 0.5)
        self.assertAlmostEqual(m["refusal_rate"], 2 / 5)
        self.assertEqual((m["content_cases"], m["abstention_cases"]), (3, 2))
        self.assertEqual(m["answer_chars_p50"], 300)

    def test_quantile_interpolates(self):
        self.assertAlmostEqual(A.quantile([1, 2, 3, 4], 0.5), 2.5)
        self.assertAlmostEqual(A.quantile([1, 2, 3, 4, 5], 0.95), 4.8)

    def test_pair_values_uses_cases_both_have(self):
        a = [row("a", "c1", "v1", 1.0), row("a", "c2", "v1", 0.5)]
        b = [row("b", "c2", "v1", 0.0), row("b", "c3", "v2", 1.0)]
        x, y, cl = A.pair_values(a, b, "combined", "content")
        self.assertEqual((x, y, cl), ([0.5], [0.0], ["v1"]))


class EndToEnd(unittest.TestCase):
    def test_compute_from_csv_and_holm_family(self):
        rows = []
        for arm, shift in (("llama33_70b", 0.0), ("scout", -0.2), ("gpt_oss_120b", -0.1), ("gemma_e2b", -0.4)):
            for cfg in A.CONFIGS:
                for i in range(12):
                    rows.append(row(arm, f"c{i}", f"v{i // 2}", max(0.0, 0.8 + shift - 0.01 * i), config=cfg))
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            A.write_csv(d / "answer_rows.csv", rows, A.ROW_FIELDS)
            (d / "arms.json").write_text('[{"arm":"llama33_70b","hostedModelsSeen":[]},{"arm":"scout","hostedModelsSeen":[]},{"arm":"gpt_oss_120b","hostedModelsSeen":[]},{"arm":"gemma_e2b","hostedModelsSeen":[]}]')
            res = A.compute(d)
            self.assertEqual(len(res["cells"]), 8)
            c = next(x for x in res["contrasts"] if x["contrast"] == "scout vs llama33_70b" and x["config"] == "full" and x["metric"] == "combined")
            self.assertAlmostEqual(c["diff"], -0.2)
            self.assertIn("p_holm", c)
            self.assertGreaterEqual(c["p_holm"], c["p_flip"])


if __name__ == "__main__":
    unittest.main()
