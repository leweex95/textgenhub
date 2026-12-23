# Changelog

## 3.4.5 - 2026-12-23

- Add DeepSeek cache-read, cache-miss and output token breakdowns with per-category tariff estimates.
- Summarize usage in workflow artifacts alongside account balance reconciliation.
- Preserve text-only API responses and leave incomplete usage unpriced.

## 3.4.4 - 2026-12-23

- Capture DeepSeek account balance snapshots around live workflows and publish sanitized reconciliation artifacts.
- Add offline balance reconciliation tests and a balance-only verification job.
- Preserve account-wide attribution limits and keep credentials and raw balances out of logs.


## 3.4.3 - 2026-12-21

- Reuse one ChatGPT tab per browser session and remove duplicate ChatGPT tabs.
- Preserve unrelated tabs and defer persistent page selection until profile verification.

## 3.4.2 - 2026-12-20

- Add persistent addressed ChatGPT conversations, durable recovery and multi-conversation monitoring.
- Preserve verified transcript identity and Markdown responses across browser restarts.
- Serialize controlled browser interruptions and provide a resumable endurance qualification harness.

## 3.4.0 - 2026-12-20

- Add persistent Gemini conversations with request reconciliation, recovery and duplicate submission protection.
- Support scoped Gemini conversations and shared browser sessions.
- Track and clean up obsolete Gemini tabs while preserving active requests and unrelated tabs.
- Add Gemini qualification tooling and regression tests.

## 3.3.5 - 2026-12-20

- Align persistent composer selection and verification with the current ChatGPT textbox and Send control.
- Use browser input for the persistent editor and record uncertainty immediately before clicking Send.
- Expose content-free browser operation diagnostics in errors and Python exceptions.

## 3.3.4 - 2026-12-20

- Verify persistent composer content and click the enabled Send control once.
- Preserve uncertain outcomes for reconciliation after a lost acknowledgement.

## 3.3.3 - 2026-12-20

- Accept the plain Show more control variant when verifying a saved prompt.

## 3.3.2 - 2026-12-20

- Verify long persistent prompts when the transcript includes the trailing
  Show more control, using the original prompt digest.

## 3.3.1 - 2026-12-20

- Verify persistent prompts against narrowly normalized rendered turns.
- Persist the conversation identity before waiting for verification and
  reconcile uncertain submissions without resending them.

## 3.3.0 - 2026-12-19

- Add ChatGPT model and Power selection with strict and warning modes.
- Verify fresh chat navigation and preserve unsubmitted drafts.

## 3.2.0 â€” 2026-12-18

- Add persistent addressed ChatGPT conversations with durable request state and separate submission and retrieval.
- Add reconciliation, bounded monitoring, browser profile verification and uncertain-submission protection.
- Support independent conversations, shared browser locking, content-free health reporting and a resumable Windows endurance runner.
- Support the current ChatGPT transcript markup.
- Windows T1 and T2 acceptance and a two-conversation live smoke test passed. Eight-hour qualification remains pending.

## 3.1.1 â€” 2026-12-18

- Fail explicitly when a scoped ChatGPT conversation cannot be restored, preventing silent conversation forks.

## 3.1.0 â€” 2026-12-17

- Add opt-in caller-owned ChatGPT conversation scopes through `TEXTGENHUB_CONVERSATION_SCOPE_FILE` and `delete_chat=False`.
- Reuse the exact account session and conversation across related requests; isolate unrelated tasks and runs without changing default disposable behavior.
- Verify fresh and resumed conversation identities, recover missing conversations before submission, and preserve the existing uncertain-attempt lock policy.
- Add offline regression tests for scope isolation, navigation, and state validation.

## 3.0.0 â€” 2026-12-16

- **Breaking:** Default ChatGPT requests to disposable conversations across Python, CLI and Node.js; opt out with `delete_chat=False`, `--keep-chat` or `deleteChat: false` for persistent multi-turn chats.
- Reuse the existing browser and empty chat page after deletion instead of reloading the homepage unnecessarily. Do not close unrelated open tabs.
- Preserve uncertain attempts for reconciliation rather than deleting or resubmitting them blindly.

## 2.1.0 â€” 2026-12-08

- Add opt-in disposable ChatGPT conversations with automatic deletion after response extraction (`delete_chat=True`, `--delete-chat`, and Node.js `deleteChat: true`).
- Add explicit deletion by conversation UUID through Python, CLI, and Node.js.
- Reuse the browser while preserving existing conversation history; prevent concurrent CLI operations in the same session.
- Report deletion failures explicitly and attempt cleanup after failed generation.
- Validate automatic and explicit deletion on the authenticated Windows self-hosted runner, including reload, inaccessible deleted conversations, preservation of a separate test conversation, and browser reuse.
- Chat deletion is currently supported only for ChatGPT.

## 2.0.2

- **Breaking:** require explicit `textgenhub.webui`, `textgenhub.api`, and `textgenhub.local` namespaces in Python. Remove flat v1 provider imports, class exports and module aliases; downstream projects must migrate before upgrading.
- **Breaking:** Node.js browser providers are exported under `webui`, and shared infrastructure under `core`. Flat v1 exports are removed.
- Install Node dependencies only when browser automation is invoked.
- Keep master dependency security updates; remove the unrelated graphifyy runtime dependency.
- Repair npm package exports and add release packaging checks.

- Update Puppeteer and lockfiles to clear high-severity runtime npm advisories.
- Keep browser-session integration checks manual so pull requests do not queue on an unavailable self-hosted runner.

## 1.2.3

- Support scraping assistant responses from ChatGPT's current accessible conversation-turn markup when the legacy thread container and `<article>` elements are absent.
- Detect the current contenteditable composer consistently during the login/session health check.
- Add local DOM regression tests for response extraction and stale-response rejection.
