"""DeepSeek usage breakdowns using a versioned published tariff."""
from datetime import datetime, timezone
from decimal import Decimal
import json
import os
from pathlib import Path
import warnings
from urllib.parse import urlsplit

PRICING_VERSION = "deepseek-2026-12-23"
PRICING_SOURCE = "https://api-docs.deepseek.com/quick_start/pricing/"
# USD per million tokens, ordered as cache hit, cache miss, output.
RATES = {
    "deepseek-flash": {"peak": ("0.006", "0.30", "1.20"), "off_peak": ("0.003", "0.15", "0.60")},
    "deepseek-v4-pro": {"peak": ("0.044", "1.32", "3.96"), "off_peak": ("0.022", "0.66", "1.98")},
}
FIELDS = ("cache_read_tokens", "cache_miss_tokens", "output_tokens")


def tariff_at(stamp):
    """Weekday peak is conservative on Chinese public holidays."""
    if stamp.tzinfo is None:
        raise ValueError("timezone required")
    utc = stamp.astimezone(timezone.utc)
    peak = utc.weekday() < 5 and (1 <= utc.hour < 4 or 6 <= utc.hour < 10)
    return "peak" if peak else "off_peak"


def breakdown(usage, model, stamp, official=True):
    usage = usage if isinstance(usage, dict) else {}
    def count(value):
        return value if type(value) is int and value >= 0 else None
    hit = count(usage.get("prompt_cache_hit_tokens", usage.get("cached_input_tokens", usage.get("cache_read_tokens"))))
    nested = usage.get("prompt_tokens_details") or {}
    if hit is None and isinstance(nested, dict):
        hit = count(nested.get("cached_tokens"))
    miss = count(usage.get("prompt_cache_miss_tokens", usage.get("uncached_input_tokens", usage.get("cache_miss_tokens"))))
    output = count(usage.get("completion_tokens", usage.get("output_tokens")))
    total_input = count(usage.get("prompt_tokens", usage.get("input_tokens")))
    if hit is None and miss is not None and total_input is not None and miss <= total_input:
        hit = total_input - miss
    if miss is None and hit is not None and total_input is not None and hit <= total_input:
        miss = total_input - hit
    valid = hit is not None and miss is not None and (total_input is None or hit + miss == total_input)
    details = usage.get("completion_tokens_details") or {}
    reasoning = count(details.get("reasoning_tokens", usage.get("reasoning_output_tokens"))) if isinstance(details, dict) else None
    tier = tariff_at(stamp) if stamp is not None else None
    effective = stamp is not None and stamp.astimezone(timezone.utc).date().isoformat() >= "2026-12-23"
    rates = RATES.get(model, {}).get(tier) if official and tier and effective else None
    prices = dict(zip(FIELDS, rates)) if rates else None
    amounts = dict(zip(FIELDS, (hit, miss, output)))
    costs = None
    if prices and valid and output is not None:
        costs = {k: str(Decimal(amounts[k]) * Decimal(prices[k]) / 1000000) for k in FIELDS}
    return {"model": model, "official_provider": official, "timestamp_utc": stamp.isoformat() if stamp else None,
            "tariff": tier, "pricing_version": PRICING_VERSION if prices else None,
            "pricing_source": PRICING_SOURCE if prices else None, "currency": "USD",
            **amounts, "input_tokens": total_input, "reasoning_tokens": reasoning,
            "usage_consistent": valid, "price_usd_per_million": prices, "estimated_cost_usd": costs,
            "estimated_total_usd": str(sum(map(Decimal, costs.values()))) if costs else None,
            "actual_cost_usd": None,
            "tariff_note": "Weekday peak assumes no Chinese public holiday." if tier == "peak" else None}


def record_response(payload, base_url, stamp):
    """Optionally append sanitized usage to the workflow's JSONL ledger."""
    destination = os.environ.get("DEEPSEEK_USAGE_LOG")
    url = urlsplit(base_url)
    official = url.scheme == "https" and url.hostname == "api.deepseek.com" and url.port in (None, 443)
    model = payload.get("model")
    if not isinstance(model, str) or len(model) > 100:
        model = None
    record = breakdown(payload.get("usage"), model, stamp, official)
    if not destination:
        return record
    try:
        path = Path(destination)
        path.parent.mkdir(parents=True, exist_ok=True)
        data = (json.dumps(record, sort_keys=True) + "\n").encode()
        fd = os.open(path, os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o600)
        try:
            os.write(fd, data)
        finally:
            os.close(fd)
    except OSError:
        warnings.warn("DeepSeek usage ledger could not be written", RuntimeWarning)
    return record
