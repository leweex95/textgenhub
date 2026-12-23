"""Capture DeepSeek account balances without recording credentials or response bodies."""
import argparse
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import urllib.error
import urllib.request

URL = "https://api.deepseek.com/user/balance"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def normalize(data):
    balances = {}
    for item in data["balance_infos"]:
        currency = item["currency"]
        if currency not in ("USD", "CNY") or currency in balances:
            raise ValueError("unsupported or duplicate currency")
        values = {}
        for field in ("total_balance", "granted_balance", "topped_up_balance"):
            value = Decimal(str(item[field]))
            if not value.is_finite() or value < 0:
                raise ValueError("invalid balance")
            values[field] = str(value)
        balances[currency] = values
    if not balances:
        raise ValueError("empty balances")
    return balances


def fetch_balance():
    key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not key:
        raise ValueError("missing_key")
    request = urllib.request.Request(URL, headers={"Authorization": "Bearer " + key})
    with urllib.request.build_opener(NoRedirect).open(request, timeout=20) as response:
        payload = response.read(65537)
        if len(payload) > 65536:
            raise ValueError("oversized_response")
    return normalize(json.loads(payload))


def reconcile(before, after):
    if before.get("status") != "ok" or after.get("status") != "ok":
        return {}
    a, b = before["balances"], after["balances"]
    return {currency: str(Decimal(a[currency]["total_balance"]) - Decimal(b[currency]["total_balance"]))
            for currency in sorted(a.keys() & b.keys())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("before", "after"))
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--require-available", action="store_true")
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    record = {"phase": args.phase, "captured_at_utc": datetime.now(timezone.utc).isoformat(),
              "run_id": os.environ.get("GITHUB_RUN_ID"),
              "run_attempt": os.environ.get("GITHUB_RUN_ATTEMPT"),
              "scope": "account_balance_snapshot"}
    try:
        record.update(status="ok", balances=fetch_balance())
    except urllib.error.HTTPError as exc:
        record.update(status="unavailable", error="http_" + str(exc.code))
    except (OSError, ValueError, KeyError, TypeError, InvalidOperation):
        record.update(status="unavailable", error="balance_fetch_failed")
    (args.directory / (args.phase + ".json")).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in record.items() if k != "balances"}, sort_keys=True), flush=True)
    if args.phase == "after":
        try:
            before = json.loads((args.directory / "before.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            before = {}
        report = {"run_id": record["run_id"], "run_attempt": record["run_attempt"],
                  "started_at_utc": before.get("captured_at_utc"),
                  "finished_at_utc": record["captured_at_utc"],
                  "account_balance_decrease": reconcile(before, record),
                  "scope": "account_wide", "verified_run_cost": None,
                  "note": "Concurrent usage, credits, top-ups, rounding and settlement delay can affect the delta."}
        (args.directory / "reconciliation.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report, sort_keys=True), flush=True)
        for phase in ("before", "after"):
            (args.directory / (phase + ".json")).unlink(missing_ok=True)
    if args.require_available and record["status"] != "ok":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
