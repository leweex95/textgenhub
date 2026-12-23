"""Offline tests for account balance reconciliation."""
import unittest
from scripts.deepseek_balance import normalize, reconcile


def snapshot(total):
    return {"status": "ok", "balances": normalize({"balance_infos": [{
        "currency": "USD", "total_balance": total,
        "granted_balance": "0", "topped_up_balance": total}]})}


class BalanceTests(unittest.TestCase):
    def test_exact_decimal_delta(self):
        self.assertEqual(reconcile(snapshot("10.12345"), snapshot("10.12")), {"USD": "0.00345"})

    def test_top_up_remains_negative(self):
        self.assertEqual(reconcile(snapshot("10"), snapshot("15")), {"USD": "-5"})

    def test_unavailable_is_not_zero(self):
        self.assertEqual(reconcile({"status": "unavailable"}, snapshot("10")), {})

    def test_reject_invalid_values(self):
        for value in ("NaN", "Infinity", "-1"):
            with self.assertRaises(ValueError):
                snapshot(value)


if __name__ == "__main__":
    unittest.main()
