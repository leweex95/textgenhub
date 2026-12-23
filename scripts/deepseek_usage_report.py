"""Summarize sanitized DeepSeek usage JSONL without making provider requests."""
import argparse
from datetime import datetime, timedelta
from decimal import Decimal
import json
import importlib.util
from pathlib import Path

# Load the standard-library-only tariff module without importing browser providers.
module_path = Path(__file__).resolve().parents[1] / "src/textgenhub/api/deepseek/usage.py"
spec = importlib.util.spec_from_file_location("deepseek_usage", module_path)
usage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(usage)
FIELDS, breakdown, tariff_at = usage.FIELDS, usage.breakdown, usage.tariff_at


def timestamp(value):
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt if dt.tzinfo else None
    except (AttributeError, TypeError, ValueError):
        return None


def window_stamp(window):
    start = timestamp(window.get("started_at_utc"))
    end = timestamp(window.get("finished_at_utc"))
    if not start or not end or end < start or end - start > timedelta(hours=48):
        return None
    tier = tariff_at(start)
    cursor = start.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    while cursor < end:
        if tariff_at(cursor) != tier:
            return None
        cursor += timedelta(hours=1)
    return start if tariff_at(end) == tier else None


def summarize(rows, window):
    groups = {}
    unknown = 0
    inferred = 0
    for row in rows:
        stamp = timestamp(row.get("timestamp_utc"))
        if stamp is None:
            stamp = window_stamp(window)
            inferred += int(stamp is not None)
        model = row.get("served_model") or row.get("model")
        # Existing Psyche records are from its pinned official DeepSeek provider.
        official = row.get("official_provider", True) is True
        item = breakdown(row, model, stamp, official)
        key = (model if isinstance(model, str) else "unknown", item["tariff"] or "unknown",
               item["pricing_version"] or "unknown")
        group = groups.setdefault(key, {"model": key[0], "tariff": key[1], "pricing_version": key[2],
            "requests": 0, "priced_requests": 0, "tokens": {k: 0 for k in FIELDS},
            "token_coverage": {k: 0 for k in FIELDS}, "price_usd_per_million": item["price_usd_per_million"],
            "estimated_cost_usd": {k: Decimal(0) for k in FIELDS}})
        group["requests"] += 1
        for k in FIELDS:
            if item[k] is not None:
                group["tokens"][k] += item[k]
                group["token_coverage"][k] += 1
        if item["estimated_cost_usd"] is None:
            unknown += 1
        else:
            group["priced_requests"] += 1
            for k in FIELDS:
                group["estimated_cost_usd"][k] += Decimal(item["estimated_cost_usd"][k])
    total = Decimal(0)
    for group in groups.values():
        cost = sum(group["estimated_cost_usd"].values())
        group["estimated_total_usd"] = str(cost) if group["priced_requests"] else None
        total += cost
        group["estimated_cost_usd"] = {k: str(v) for k, v in group["estimated_cost_usd"].items()} if group["priced_requests"] else None
    return {"currency": "USD", "requests": len(rows), "unpriced_requests": unknown,
            "window_inferred_requests": inferred, "estimated_total_usd": str(total) if len(rows) > unknown else None,
            "actual_cost_usd": None, "groups": list(groups.values()),
            "note": "Costs use published tariffs. Weekday peak assumes no Chinese public holiday. Output includes reasoning tokens. Partial totals exclude unpriced requests."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, action="append", required=True)
    parser.add_argument("--window", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    window = json.loads(args.window.read_text(encoding="utf-8")) if args.window.exists() else {}
    rows = []
    missing = 0
    for path in args.input:
        if not path.exists():
            missing += 1
            continue
        rows.extend(json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip())
    report = summarize(rows, window)
    report["missing_input_files"] = missing
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    main()
