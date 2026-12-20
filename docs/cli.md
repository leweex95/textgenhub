# CLI Reference

## Usage

```bash
poetry run textgenhub <provider> [options]
```

## Providers

| Provider | Command | Requires |
|---|---|---|
| ChatGPT | `textgenhub chatgpt` | Node.js + Chrome |
| Gemini | `textgenhub gemini` | Node.js + Chrome; Google sign-in recommended |
| DeepSeek (browser) | `textgenhub deepseek` | Node.js + Chrome |
| Perplexity | `textgenhub perplexity` | Node.js + Chrome |
| Grok | `textgenhub grok` | Node.js + Chrome |
| Ollama | `textgenhub ollama` | Ollama running |
| DeepSeek API | `textgenhub deepseek-api` | API key |

### Gemini

```powershell
poetry run textgenhub gemini --session 0 --prompt "Explain recursion" --output-format raw
```

Gemini uses the existing ChatGPT browser session profiles. Sign in to Google in the selected profile if needed. The default session is the last active one. `--timeout` sets the response wait in seconds.

## Persistent ChatGPT conversations

These commands use the configured authenticated ChatGPT browser session and persist conversation handles and request status across invocations. `create` makes a local handle; ChatGPT assigns the real conversation ID after the first prompt. `attach` accepts a manual conversation UUID or `/c/` URL.

```powershell
poetry run textgenhub conversation create --session 0
poetry run textgenhub conversation attach https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef --session 0
poetry run textgenhub conversation submit --handle HANDLE --request-id request-001 --prompt "Remember 41"
poetry run textgenhub conversation status --handle HANDLE --request-id request-001
poetry run textgenhub conversation retrieve --handle HANDLE --request-id request-001
poetry run textgenhub conversation disconnect --handle HANDLE
```

Submission and retrieval are separate commands, so they can run in different caller processes. A duplicate request ID or unresolved submission is rejected to prevent a silent replay. Disconnect only releases the TextGenHub handle; it does not delete the conversation. See [Windows browser acceptance](windows-conversation-acceptance.md) for a manual authenticated-browser check.

## All Options

| Option | Description | Providers |
|---|---|---|
| `--prompt` | The text prompt to send | All |
| `--headless` | Run browser headless (default: true) | Web UI |
| `--output-format` | `json` (default), `html`, or `raw` | Web UI / Ollama |
| `--timeout` | Timeout in seconds | All |
| `--typing-speed` | Seconds per character | Web UI |
| `--session` | Session index | ChatGPT |
| `--close` | Close session after response | ChatGPT |
| `--model` | Model name | Ollama / DeepSeek API |
| `--host` | Ollama host | Ollama |
| `--port` | Ollama port | Ollama |
| `--system-prompt` | System prompt | Ollama / DeepSeek API |
| `--api-key` | DeepSeek API key | DeepSeek API |
| `--temperature` | Sampling temperature (0.0–2.0) | DeepSeek API |
| `--max-tokens` | Max output tokens | DeepSeek API |

## Examples

### ChatGPT

Use the model and effort labels available in your ChatGPT account.

```powershell
poetry run textgenhub chatgpt --prompt "Explain recursion" --model "GPT-6 Luna" --effort High --selection-failure error
```

`--selection-failure warn` logs a warning and continues with the current UI selection if selection fails. The default `error` stops before submission. Both selection arguments are optional.

```bash
# Basic
poetry run textgenhub chatgpt --prompt "Explain quantum computing"

# Character-by-character typing
poetry run textgenhub chatgpt --prompt "Explain quantum computing" --typing-speed 0.05

# Specific session with auto-close
poetry run textgenhub chatgpt --prompt "Explain quantum computing" --session 1 --close
```

### Ollama

```bash
# JSON output (default)
poetry run textgenhub ollama --prompt "What is machine learning?" --model llama3

# Raw text output
poetry run textgenhub ollama --prompt "What is machine learning?" --model llama3 --output-format raw

# With system prompt
poetry run textgenhub ollama --prompt "Translate to French: Hello world" \
    --model llama3 --system-prompt "You are a translator"
```

### DeepSeek API

```bash
# Basic
DEEPSEEK_API_KEY=sk-... poetry run textgenhub deepseek-api --prompt "What is machine learning?"

# Custom model and temperature
DEEPSEEK_API_KEY=sk-... poetry run textgenhub deepseek-api --prompt "Write Python code" \
    --model deepseek-coder --temperature 0.7 --max-tokens 500

# Raw output
DEEPSEEK_API_KEY=sk-... poetry run textgenhub deepseek-api --prompt "Tell me a joke" --output-format raw
```

## Output Formats

### JSON (default)

```json
{
  "provider": "chatgpt",
  "method": "headless",
  "timestamp": "2025-11-13T20:14:44.465890",
  "prompt": "What is 2 + 2?",
  "response": "2 + 2 equals 4.",
  "html": ""
}
```

### HTML / Raw

```bash
# HTML output
poetry run textgenhub chatgpt --prompt "Generate a report" --output-format html

# Raw text (no metadata)
poetry run textgenhub chatgpt --prompt "Summarize the crisis" --output-format raw
```

### ChatGPT chat deletion

```bash
poetry run textgenhub chatgpt --session 0 --prompt "Debug prompt" --delete-chat
poetry run textgenhub chatgpt --session 0 --delete-conversation 01234567-89ab-cdef-0123-456789abcdef
```

The first command creates and deletes a fresh conversation; the second deletes only the specified conversation. Add `--close` to close the browser afterwards. Failed deletion produces a nonzero exit.

See [Long-running persistent conversations](persistent-recovery.md) for recovery, monitoring, and Windows acceptance.
