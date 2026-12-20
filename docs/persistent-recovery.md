# Long-running persistent conversations

The existing `Conversation` interface remains available. Submission occurs once.
Status and retrieval can run in a new process using the saved handle and request ID.

~~~python
from textgenhub.webui.chatgpt import Conversation, ConversationError

client = Conversation.attach("https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef", session=2)
# Save client.handle and the unique request ID in your application before submitting.
client.submit("Produce the report", "report-001")

# In a later process
client = Conversation(saved_handle)
status = client.wait("report-001", timeout=7200, poll_interval=5,
                     stable_seconds=10, stall_seconds=120)
if status["state"] == "completed":
    response = client.retrieve("report-001")
~~~

~~~powershell
poetry run textgenhub conversation status --handle $handle --request-id $request
poetry run textgenhub conversation reconcile --handle $handle --request-id $request
poetry run textgenhub conversation wait --handle $handle --request-id $request --timeout 7200 --poll-interval 5
poetry run textgenhub conversation retrieve --handle $handle --request-id $request
~~~

`status` and `reconcile` inspect the exact conversation without submitting.
`wait` polls until completion, a terminal condition, the outage limit, or the
caller deadline. A deadline returns the last state with `timedOut: true`.
It never cancels generation. A stalled generation is reported with
`stalled: true` and remains generating. Browser calls can take additional
time beyond the polling deadline. Browser subprocesses are bounded by
`TEXTGENHUB_OPERATION_TIMEOUT_SECONDS` (default 300 seconds, maximum 3600).
A submission timeout is uncertain and must be reconciled before any retry.
The default wait is 24 hours and five
consecutive outage polls end the wait. Call `retrieve` after completion.

## States and recovery

| State | Meaning |
| --- | --- |
| `prepared` | Local intent exists before a possible submission. |
| `submitted` | Submission returned with the addressed conversation ID. |
| `generating` | The matching user turn is visible and completion is not yet stable. |
| `completed` | The response has been saved locally. T1's `status: complete` is retained. |
| `failed` | A verified generation failure or local pre-submission interruption. |
| `submission_outcome_uncertain` | The matching turn or identity cannot be verified. No replay is allowed. |
| `service_unavailable` | Browser or service transport failed. Retry polling after the indicated delay. |
| `authentication_required` | Sign in to the configured dedicated profile. |
| `usage_limit_reached` | The UI reports a limit. Respect the provider's limit. |
| `conversation_unavailable` | The addressed conversation cannot be loaded. An HTTP 404/410 is marked `permanent`; other failures may be temporary. |
| `context_exhausted` | The UI explicitly reports a context limit. |

Submission intent, a prompt hash, the preceding turn hashes, transitions,
observations and completed response are stored in the local conversation
registry. The default is `%LOCALAPPDATA%\textgenhub\conversations.json` on
Windows. Set `TEXTGENHUB_CONVERSATIONS` to an absolute private file path to
choose another location. Protect and back up this file as it contains
response text. Do not share it between machines or edit it while clients run.
A completed result is cached before it is returned. A request ID cannot be
reused in the same conversation. A second handle for the same conversation
cannot submit while a request remains outstanding.

On a recoverable connection failure, polling reconnects to the configured
browser profile and verifies the conversation. The browser's profile path
is checked through Chrome's version page. Read-only attempts use bounded
exponential backoff and a persisted circuit breaker. An abandoned browser
lock is reconciled automatically only when its owner matches the persistent
request's saved lock owner and the original process is gone. Other provider
locks and unverifiable journals remain protected. No submission is retried
automatically. A crash before a new conversation's URL is recorded can leave
an uncertain request that cannot be safely matched. Existing T1 requests
without turn hashes may also remain uncertain.

The persistent provider manages one tab in the verified configured profile.
It closes other tabs, including unrelated and extension tabs, when opening an
addressed conversation. Use a profile where those tabs may be closed. Browser
operations serialize on the profile lock. Other providers retain their existing
tab behavior.

DOM evidence is conservative. Changed, truncated or virtualized histories,
ambiguous user turns, absent message roles, and UI changes can prevent
reconciliation. Completion requires an associated assistant turn with an
explicit final-assistant and final-response markers or a finished-successfully
status and end-turn marker, no stop control,
and stable text for the configured interval. Without the markers the state is
`submission_outcome_uncertain` with `completion_unverified`. Limit and context detection
depends on explicit English UI alerts. Review uncertain results in the
original conversation. Never submit the same work under a new ID merely
because a timeout occurred.

Completed records from older versions lack terminal evidence. They are
revalidated against the original conversation before delivery. Records without
a prompt hash remain uncertain because their response ownership cannot be
established.

## Windows acceptance

Prerequisites are Windows 10/11, PowerShell 7, Python 3.13, Poetry, Node.js
22.12 or newer, Chrome, and an authenticated dedicated TextGenHub profile.
Install dependencies from the checkout.

~~~powershell
poetry install
npm ci
poetry run textgenhub sessions list
# If needed, create and sign in to a dedicated profile.
poetry run textgenhub sessions init --index 0

# Deterministic fault injection, no browser required
.\tests\windows-conversation-recovery.ps1

# Live test appends one nonce prompt to the explicitly selected conversation.
.\tests\windows-conversation-recovery.ps1 -Live -Session 0 `
  -ConversationUrl 'https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef'
~~~

The script retains a request record in its printed temporary
directory. Exit codes 73 and 74 are intentional child-process crashes after
submission and after durable completion. On failure, inspect that record
and the original conversation before taking any action. Avoid rerunning the
live command to recover the same request.

## Acceptance checklist

| Scenario | Automated coverage | Windows live verification |
| --- | --- | --- |
| Long generation and stalls | Simulated clock and DOM turns | Observe a long agentic request |
| Interrupted submission and duplicate prevention | Matching/mismatched turns and dead-owner lock | Verify UI behavior during a controlled interruption |
| Caller crash and completed response delivery | Separate process and durable response tests | Live script crashes caller at both boundaries |
| Browser disconnect and restart | Transport classification and retry policy tests | Restart the dedicated browser and reconcile the same request |
| Service outage and circuit breaker | Injected outage clock and bounded polling | Verify during an actual outage if available |
| Authentication expiry and usage limit | Injected UI states | Verify when encountered; do not bypass limits |
| Context exhaustion and inaccessible conversation | Injected alerts and mismatched history | Verify with a disposable test conversation |
| Legacy providers and CLI | Existing regression and package suites | Check against the configured Windows installation |

The script's offline tests use simulated service evidence. The live script
covers caller crashes and response recovery with the actual browser. Browser
restart, service outages, authentication expiry, usage limits and context
exhaustion require separate observation. Record Windows and Chrome versions,
session index, request ID, and results when completing those checks. T1 and T2
live acceptance remain pending until their respective Windows checks pass.


## Device validation of PR #110

On 2026-12-18, the PR head passed 25 JavaScript tests and 37 Python tests
on Windows. Python required disabling incompatible auto-loaded pytest plugins.
The configured Chrome 159 session was launched for a fresh test submission.
The T1 command returned Ă˘â‚¬Ĺ›ChatGPT did not assign a conversation URL after
submission.Ă˘â‚¬ĹĄ The request was retained as uncertain and its browser lock
was preserved. The exact test turn could not be verified in the browser.
The existing-conversation acceptance script therefore remains unverified.
No replay or lock abandonment was performed.

## Windows acceptance follow-up (2026-12-18)

The merged implementation encountered a changed ChatGPT transcript DOM. The
first fresh submission remained uncertain in its journal. Read-only inspection
identified the unique test nonce in the addressed test conversation, with a
completed assistant turn. The original prompt was not replayed. A follow-up
fix supports the observed role-bound transcript markers. With that fix, the
Windows persistent-conversation script passed on the test conversation, and the
Windows recovery script passed its caller-crash and interrupted-delivery checks.
Browser interruption and overnight qualification remain pending.

## Chat-open refusal

When ChatGPT displays â€śWe couldn't open this chatâ€ť, TextGenHub records a
hold for that exact conversation, including its other local handles. It does
not submit, reload or switch chats while the hold is active. Status and
retrieval can still return a response already saved locally.

If the UI supplies a local retry time, operations remain blocked until the
next occurrence of that time. A subsequent operation must verify the original
conversation before submitting. If no time is supplied, the hold requires
operator confirmation. Inspect the provider UI independently and only after
the chat is available run:

```powershell
textgenhub conversation clear-chat-block --handle HANDLE --confirm-chat-available
```

The Python equivalent is `conversation.clear_chat_block(chat_available=True)`.
Clearance does not replay a request. Reconcile any uncertain submission first.
A timed hold cannot be cleared before its recorded retry time. The UI does
not expose a date or timezone, so the local browser host clock is used.
