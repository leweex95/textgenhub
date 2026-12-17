# Session Management (ChatGPT)

Sessions persist login state so you don't need to sign in every time.

## Session Storage

Sessions are stored centrally at:

`%LOCALAPPDATA%\textgenhub\sessions.json`

## CLI Commands

```bash
# List all sessions
poetry run textgenhub sessions list

# Show the sessions file path
poetry run textgenhub sessions path

# Create a new session (opens browser for login)
poetry run textgenhub sessions init

# Create a specific session index
poetry run textgenhub sessions init --index 0
poetry run textgenhub sessions init --index 2
```

## Recovering Sessions

If sessions are corrupted or you're moving to a new machine:

```powershell
# 1. Clear existing sessions
Remove-Item $env:LOCALAPPDATA\textgenhub\sessions.json

# 2. Re-initialize
poetry run textgenhub sessions init --index 0
poetry run textgenhub sessions init --index 1
poetry run textgenhub sessions init --index 2

# 3. Verify
poetry run textgenhub sessions list
```

## Interrupted legacy browser requests (do not delete session data)

A stale lock is not evidence that the remote request finished. Never rerun the
original uncertain invocation. Stop Psyche/TextGenHub jobs and any other
callers of the session, confirm the prior isolated CI execution is terminal,
inspect the dedicated browser locally, then close that browser normally.
Do not close unrelated browsers or delete conversations. If the browser is
still generating, leave the lock in place until the operator has resolved it.

From a checkout containing this recovery command, list only lock metadata:

```powershell
Get-ChildItem (Join-Path $env:LOCALAPPDATA 'textgenhub') -Filter 'sessions.json.*.lock' |
  Select-Object Name, Length, LastWriteTime
```

Use the exact port from the filename. Inspect without modifying anything:

```powershell
node src/textgenhub/webui/chatgpt/recover-attempt-lock.js PORT
```

Only for an empty legacy lock, after confirming all callers stopped and the
dedicated browser closed, explicitly abandon the original run as inconclusive:

```powershell
node src/textgenhub/webui/chatgpt/recover-attempt-lock.js PORT --abandon-empty-legacy-after-local-quiescence PRIOR_RUN_ID
```

The command reserves the loopback port and durably archives the disposition
before removing the exact empty lock. A nonempty or unknown lock remains blocked.
It never claims remote completion, response delivery, or permission to replay.
Keep the archive and original acceptance evidence. A subsequent run must use a
fresh isolated runtime and new execution identity, not a retry of the old run.

### Journaled uncertain requests

If inspection reports `remote_outcome_uncertain`, do not use the empty legacy
recovery command. Stop local callers, inspect and close the dedicated browser
normally, and confirm the exact failed run is terminal. Use the SHA-256 from
the read-only inspection (not the prompt or conversation identifier).

```powershell
node src/textgenhub/webui/chatgpt/recover-attempt-lock.js PORT --abandon-uncertain-journal-after-local-quiescence PRIOR_RUN_ID JOURNAL_SHA256
```

This only accepts a well-formed, unchanged journal with an absent local
owner and a reservable loopback port. It preserves the exact journal in a
durable archive, marks the original execution inconclusive, and never
authorizes replay. Unverifiable journals remain blocked. An existing Psyche
execution claim is separate and must also be dispositioned or isolated.

### Explicit task-scoped conversations

A caller may set `TEXTGENHUB_CONVERSATION_SCOPE_FILE` for one task lifetime to an absolute, initially nonexistent file in a private temporary directory. Call ChatGPT with `delete_chat=False`, `max_trials=1`, and preferably `close=False`. The first call opens a new conversation; later calls resume only the recorded conversation and account session. Use a distinct file for each unrelated task or run. The caller owns cleanup of the file, serialization of requests for the scope, and any remote chat retention decisions. If a conversation is missing, a fresh chat can be opened before submission. An uncertain submission is never automatically replayed or unlocked. Scope state contains conversation IDs; do not log or publish it.
