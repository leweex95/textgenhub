# Windows persistent conversation acceptance

This check uses an actual authenticated ChatGPT browser session. It is not part of CI and has not been run as part of the automated test suite.

## Prerequisites

- Windows 10 or 11 with PowerShell 7, Python 3.13, Poetry, Node.js 22.12 or newer, Git, and Chrome.
- A TextGenHub checkout with dependencies installed and the current branch checked out.
- A dedicated TextGenHub Chrome profile already signed in to ChatGPT. Keep its browser running and use the exact manually created conversation URL you intend to continue. Do not use a normal Chrome profile that is already running under another remote debugging configuration.
- The selected `sessions` entry points at that browser's loopback debugging port and profile directory. `sessions init` creates an isolated profile and prompts for ChatGPT sign-in if you do not have one.
- The prompt appends one test message to the selected conversation; choose a conversation suitable for that addition.

## Setup and run

In PowerShell, from a parent directory where the checkout can be created:

```powershell
git clone https://github.com/leweex95/textgenhub.git
Set-Location .\textgenhub
poetry install
poetry run textgenhub sessions list
```

If no authenticated session exists, initialize a dedicated one and finish sign-in in its Chrome window:

```powershell
poetry run textgenhub sessions init --index 0
```

Open the existing ChatGPT conversation in that TextGenHub-managed Chrome window. Then run the acceptance script from the repository root:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\tests\windows-persistent-conversation.ps1 `
  -ConversationUrl 'https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef' `
  -Session 0
```

The script attaches by exact URL, submits a unique nonce prompt, polls status using fresh CLI processes, retrieves the response in another process, verifies the addressed conversation ID and nonce, then disconnects the local handle. A successful run prints `PASS`. Preserve the output and record the actual Windows/Chrome version and session index as acceptance evidence.

Automated CI covers deterministic handle, identity, request journal, replay refusal, lock concurrency, Python call separation, and regression tests without authenticated browser access. Only the script above verifies the real ChatGPT UI and authenticated session; T1 remains pending Windows browser acceptance until it passes.
