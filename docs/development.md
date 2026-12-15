# Development

## Project Structure

```
src/textgenhub/
├── webui/            # Browser automation (ChatGPT, DeepSeek, Perplexity, Grok)
│   ├── chatgpt/
│   ├── deepseek/
│   ├── grok/
│   └── perplexity/
├── local/            # Local inference (Ollama)
│   └── ollama/
├── api/              # API-key providers (DeepSeek API)
│   └── deepseek/
├── core/             # Shared provider base class
└── utils/            # Shared utilities
```

## Package.json

This project maintains two `package.json` files:

- `./package.json` — npm package manifest
- `./src/textgenhub/package.json` — Node.js dependencies for web UI providers

When modifying Node.js dependencies, update **both** files.

## Provider Architecture

Each WebUI provider has a Python wrapper that calls a Node.js CLI script. API and local providers use direct HTTP requests and do not depend on Node.js:

```
webui/provider.py ──> node provider_cli.js ──> puppeteer
api/provider.py   ──> REST API
local/provider.py ──> local inference server
```

The base class (`SimpleProvider`) handles subprocess invocation. Path resolution is strict:

```python
provider = SimpleProvider("chatgpt", "chatgpt_cli.js", script_dir=Path(__file__).parent)
```

## Adding a New Provider

1. Create `src/textgenhub/webui/<name>/` (or `local/` / `api/`)
2. Add `__init__.py`
3. Create `<name>.py` with an `ask()` function; use `SimpleProvider` for WebUI providers only
4. For WebUI providers, create `<name>_cli.js` (Node.js script, outputs JSON to stdout)
5. Export from the appropriate provider namespace; never add flat root-level provider aliases
6. Add CLI subparser in `src/textgenhub/cli.py`

## Testing

```bash
poetry install --with dev
pytest
```

## Dev Tools

Run `.\setup.ps1` and answer "y" to the dev tools prompt, or install manually:

### Ponytail (AGENTS.md)

The `AGENTS.md` file defines the project's coding philosophy — "lazy senior dev mode." It's not a package; it's a constraint file that tells agents (and humans) to prefer minimal code, no over-engineering, and stdlib over dependencies. It's version-controlled in the repo root.

### Graphify

Graphify generates a code dependency graph (`graphify-out/`) to help agents understand the codebase structure. It's a compiled Windows binary.

```powershell
# Install (manual download)
# Download from: https://github.com/anthropics/graphify/releases
# Place graphify.exe somewhere in PATH

# Generate/update the code graph
graphify update .

# Output lives in graphify-out/ (gitignored)
```

### Pre-commit Hooks

```powershell
poetry run pre-commit install
```

## CI

Unit tests and packaging run on every PR update. Live integration tests are a separate workflow on the repository-scoped runner using the standard `self-hosted` and `Windows` labels (no custom label required), and are not triggered by ordinary PR events. A new explicit run supersedes any previous queued or running integration request.

To test a release candidate, push its exact commit to a dedicated branch such as `integration/pr-56` (`git push origin HEAD:refs/heads/integration/pr-56`). Create or advance that branch only when you want a live run. All six providers are selected for branch-triggered runs. After the workflow is on master, `Live integration tests` also supports manual dispatch with a provider list. Re-run the existing workflow for the same SHA if needed; advance the integration branch after code changes. A successful run only validates that commit, not later changes.

Live prerequisites: set the `DEEPSEEK_API_KEY` repository Actions secret, start Ollama on port 11434 and install the configured model (default `llama3`), and ensure the runner account has the browser provider sessions configured. Grok live tests use non-headless mode, as documented by its provider; a Windows service may require an interactive runner session for this. A missing prerequisite is a failed live check, not a passing or skipped one. Browser error HTML stays on the runner because it may contain private account data; inspect locally rather than uploading it to public CI artifacts.

Only trusted repository writers should push integration branches. Keep the runner restricted to trusted code; a public repository with a persistent self-hosted runner remains a security risk.

- **Nightly regression tests** run against all providers
- **Codecov** tracks Python test coverage
- GitHub Actions workflows in `.github/workflows/`
