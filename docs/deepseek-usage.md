# DeepSeek usage breakdown

`from textgenhub.api.deepseek import ask_with_usage` returns the response text and a sanitized usage record. Existing `ask` callers continue receiving text.

Each record includes cache-read, cache-miss and output token counts, the applicable USD price per million tokens, and estimated costs for each category. Reasoning tokens are included in output. Missing or inconsistent usage remains unpriced.

The live workflow produces `usage-breakdown.json` alongside account balance reconciliation. TextGenHub API calls are recorded when `DEEPSEEK_USAGE_LOG` is set. Psyche experiment ledgers are summarized from their existing usage files. When a ledger lacks timestamps, the workflow uses its execution window only if the entire window shares one tariff. Other providers and unrecognized models remain unpriced.

Rates are versioned from the [official pricing page](https://api-docs.deepseek.com/quick_start/pricing/). Weekday peak estimates assume no Chinese public holiday. These are usage-derived estimates. Account balance changes are reported separately and may include other activity.
