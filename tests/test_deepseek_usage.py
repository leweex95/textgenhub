import unittest
import sys
from pathlib import Path
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import patch, Mock

from textgenhub.api.deepseek.usage import breakdown, tariff_at
from textgenhub.api.deepseek.deepseek import ask_with_usage
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.deepseek_usage_report import summarize, window_stamp


def stamp(hour):
    return datetime(2026, 12, 23, hour, tzinfo=timezone.utc)


class UsageTests(unittest.TestCase):
    def test_rates_and_subsets(self):
        usage = {"prompt_tokens": 1000, "prompt_cache_hit_tokens": 800,
                 "prompt_cache_miss_tokens": 200, "completion_tokens": 100,
                 "completion_tokens_details": {"reasoning_tokens": 40}}
        result = breakdown(usage, "deepseek-flash", stamp(12))
        self.assertEqual(result["cache_read_tokens"], 800)
        self.assertEqual(result["reasoning_tokens"], 40)
        self.assertEqual(Decimal(result["estimated_total_usd"]), Decimal("0.0000924"))
        peak = breakdown(usage, "deepseek-flash", stamp(7))
        self.assertEqual(Decimal(peak["estimated_total_usd"]), Decimal("0.0001848"))

    def test_incomplete_or_inconsistent_usage_is_unpriced(self):
        for usage in ({"prompt_tokens": 10, "completion_tokens": 2},
                      {"prompt_tokens": 10, "prompt_cache_hit_tokens": 8,
                       "prompt_cache_miss_tokens": 8, "completion_tokens": 2}):
            self.assertIsNone(breakdown(usage, "deepseek-flash", stamp(12))["estimated_total_usd"])

    def test_unknown_provider_and_model(self):
        self.assertIsNone(breakdown({}, "other", stamp(12))["price_usd_per_million"])
        self.assertIsNone(breakdown({}, "deepseek-flash", stamp(12), False)["price_usd_per_million"])

    def test_window_crossing_peak_is_unpriced(self):
        window = {"started_at_utc": stamp(5).isoformat(), "finished_at_utc": stamp(11).isoformat()}
        self.assertIsNone(window_stamp(window))
        report = summarize([{"model": "deepseek-flash", "input_tokens": 10, "output_tokens": 2}], window)
        self.assertEqual(report["unpriced_requests"], 1)

    def test_existing_ledger(self):
        window = {"started_at_utc": stamp(12).isoformat(), "finished_at_utc": stamp(13).isoformat()}
        row = {"served_model": "deepseek-flash", "input_tokens": 1000,
               "cached_input_tokens": 800, "uncached_input_tokens": 200, "output_tokens": 100}
        report = summarize([row], window)
        self.assertEqual(report["window_inferred_requests"], 1)
        self.assertEqual(Decimal(report["estimated_total_usd"]), Decimal("0.0000924"))

    @patch("textgenhub.api.deepseek.deepseek.requests.post")
    def test_ask_with_usage_preserves_text(self, post):
        response = Mock(status_code=200)
        response.json.return_value = {"model": "deepseek-flash", "choices": [{"message": {"content": "ok"}}],
            "usage": {"prompt_tokens": 10, "prompt_cache_hit_tokens": 0,
                      "prompt_cache_miss_tokens": 10, "completion_tokens": 2}}
        post.return_value = response
        text, usage = ask_with_usage("synthetic", api_key="test-key")
        self.assertEqual(text, "ok")
        self.assertEqual(usage["cache_miss_tokens"], 10)
        self.assertNotIn("synthetic", str(usage))


if __name__ == "__main__":
    unittest.main()
