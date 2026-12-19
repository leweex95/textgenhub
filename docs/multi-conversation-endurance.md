# Persistent multi-conversation contract

For the corrected acceptance procedure and current evidence limits, see
[Set B qualification](set-b-qualification.md) and [Set A matrix](set-a-final.md).
Account restrictions apply to the configured profile or to all sessions sharing
the same non-secret `accountKey`. After the provider permits access, use
`poetry run textgenhub conversation clear-restriction --session 0 --confirm-provider-available`.
Read-only recovery can still retrieve a completed response while restricted.

The Python interface remains textgenhub.webui.chatgpt.Conversation. Persist the
handle and a unique request ID before submitting. Attach accepts an existing
ChatGPT URL or UUID and a configured session index. Multiple handles may refer
to the same conversation. They share submission exclusion and duplicate-ID
checks. Use one registry on one host for all cooperating clients.

~~~python
from concurrent.futures import ThreadPoolExecutor
from textgenhub.webui.chatgpt import Conversation, ConversationError

a = Conversation.attach(existing_url_a, session=0)
b = Conversation.attach(existing_url_b, session=0)
# Persist a.handle, b.handle and the request IDs in the calling application.
a.submit("First task", "task-a-001")
b.submit("Second task", "task-b-001")

# These calls may run in separate processes, including after a restart.
with ThreadPoolExecutor(max_workers=2) as pool:
    statuses = list(pool.map(lambda pair: Conversation(pair[0]).wait(pair[1]),
                             [(a.handle, "task-a-001"), (b.handle, "task-b-001")]))
for client, rid, status in zip((a, b), ("task-a-001", "task-b-001"), statuses):
    if status["state"] == "completed":
        response = client.retrieve(rid)
    else:
        # Inspect the machine-readable state before taking action.
        pass
~~~

submit returns handle, requestId, conversationId and state. status and reconcile
inspect the addressed request without submitting. wait polls with a configurable
timeout and returns a state dictionary; timedOut means generation was not
cancelled. retrieve returns the cached completed response or raises
ConversationError with a state. disconnect marks the local handle disconnected
and leaves the remote conversation intact. See persistent-recovery.md for state
semantics and recovery limits. Never retry an uncertain submission under a new ID.

Conversation.list() returns handles, conversation IDs, session indices,
connection flags and request metadata. Conversation.health() returns local
counts. Neither contacts ChatGPT. Set TEXTGENHUB_DIAGNOSTICS=1 for JSON
diagnostic events on stderr. Events contain fixed codes and hashed identifiers.
The registry contains completed responses and must be kept private. The list
command exposes request IDs and conversation IDs to its caller.

~~~powershell
poetry run textgenhub conversation list
poetry run textgenhub conversation health
poetry run textgenhub conversation status --handle $handle --request-id $request
poetry run textgenhub conversation reconcile --handle $handle --request-id $request
~~~

Registry updates use short exclusive transactions. Operations on the same
conversation are serialized across processes; browser DOM operations sharing a
debug port are serialized across providers using the existing session lock.
Different browser sessions can proceed independently. Polling sleeps outside
these locks. A dead persistent submission lock can be archived only with its
matching persisted owner; reconciliation never replays the prompt. Unverifiable
or legacy locks still require operator investigation. A browser outage or
authentication problem is reported per request. Shared browser or account
restrictions can affect every conversation using that session.

Use a local filesystem with atomic rename and exclusive file creation. Do not
run older T1/T2 binaries against the same registry concurrently with T3 because
their lock ordering differs. Back up the registry privately and stop clients
before upgrading. Separate registries cannot coordinate aliases or submissions.
External manual edits or submissions can invalidate DOM history and cause
uncertain results. Browser UI changes can also prevent safe reconciliation.

# Windows eight-hour qualification

Use Windows 10/11, PowerShell 7, Python 3.13, Node.js 22.12+, Chrome, Poetry,
and an authenticated dedicated TextGenHub browser profile. Prepare at least
two distinct existing disposable ChatGPT conversations in that profile. Obtain
permission to append test prompts and to close and restart the entire dedicated
browser. Keep other clients and human users away from that profile during the
run. The default cadence is one prompt per conversation every 15 minutes.
Choose a slower cadence if required by the provider or account. The minimum
accepted interval is five minutes. Read-only polling occurs every 15 seconds
while a response is pending. The runner stops on restrictions and never
attempts to bypass authentication or limits.

From the repository root, install and inspect sessions.

Run qualification from a clean Git checkout. The runner records the tracked
source commit and refuses resume with a different or dirty checkout. Installed
wheels without a tracked source checkout can run smoke checks, but cannot
qualify. Keep the checkout unchanged throughout the run.

~~~powershell
poetry install
npm ci
poetry run textgenhub sessions list
# Initialize and sign in to a dedicated profile if needed.
poetry run textgenhub sessions init --index 0
$urls = @(
  'https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef',
  'https://chatgpt.com/c/11234567-89ab-cdef-0123-456789abcdef'
)
$checkpoint = "$env:LOCALAPPDATA\textgenhub\qualification\overnight.json"
.\tests\windows-conversation-endurance.ps1 -ConversationUrl $urls -Session 0 -Checkpoint $checkpoint -InterruptBrowser -DedicatedProfileConfirmed
~~~

In a second PowerShell window, monitor without touching the browser.

~~~powershell
$checkpoint = "$env:LOCALAPPDATA\textgenhub\qualification\overnight.json"
.\tests\windows-conversation-endurance.ps1 -Checkpoint $checkpoint -Monitor
~~~

After an unexpected interruption, inspect the checkpoint and resume with the
same registry and profile. Resume first reconciles outstanding intent and
never resubmits it. Operator resume counts as a manual intervention, so the
run cannot qualify as an unattended pass.

~~~powershell
Get-Content -Raw -LiteralPath $checkpoint | ConvertFrom-Json
.\tests\windows-conversation-endurance.ps1 -Checkpoint $checkpoint -Resume -InterruptBrowser -DedicatedProfileConfirmed
Get-Content -Raw -LiteralPath "$checkpoint.report.json" | ConvertFrom-Json
~~~

A fresh run needs a new checkpoint path. Preserve the checkpoint, report,
TextGenHub version, Windows and Chrome versions, session index and timestamps.
The checkpoint stores identifiers and test nonce values. The separate private
conversation registry also stores responses. Do not publish either registry or
browser profile. Do not rerun an uncertain request manually.

To stop, press Ctrl+C once in the runner window and wait for the command to
return. Check the monitor and checkpoint before resuming. Do not start a second
runner against the same checkpoint. An interrupted submission may remain
uncertain and require inspection of the original conversation.

For Set B, retain the report and checkpoint privately, record the checkout SHA
and host versions, and review the report before signing off.

~~~powershell
git rev-parse HEAD
git status --short
Get-ComputerInfo | Select-Object WindowsProductName, WindowsVersion
node --version
python --version
Get-Content -Raw -LiteralPath "$checkpoint.report.json" | ConvertFrom-Json
~~~

Require a zero runner exit and a report with `verdict: pass`, the matching
`testedCommit`, at least 28800 elapsed seconds, both fault types, matching
request and retrieval counts, and zero violation counters. Review the browser
version and addressed conversations separately. The runner records observed
matching user turns and local journal transitions. It cannot audit external
creation or deletion.

The runner submits nonce prompts to the existing conversations. It terminates
a child caller after acknowledgement, and with the explicit browser flag closes
the verified dedicated Chrome instance once after the first batch. Subsequent
read-only status calls reconnect to that profile and verify the addressed
conversations. Each response must match its nonce. It checks matching DOM turns
and the durable submission history for duplicate evidence. It does not create
or delete conversations. Browser interruption is controlled between operations,
so this scenario does not test a browser crash during the exact Enter event.
T2 fault tests cover the uncertain submission boundary. Provider outages,
usage limits, authentication expiry and context exhaustion require separate
observations when available. External activity and deletions outside TextGenHub
are outside the audit scope.

## Qualification decision

A pass requires at least eight hours elapsed, at least two verified requests in
each of at least two distinct conversations, both controlled fault types,
matching submitted/completed/retrieved counts, and all detected interruptions
recovered. Identity violations, duplicate submissions, unintended creation or
deletion observed in scope, failed retrievals, lost completed responses, manual
interventions, restrictions, outages and sampling gaps must all be zero.
The report records these metrics and coverage gaps. A missing fault or insufficient
duration is incomplete. Any recorded violation is a failure. A nonzero process
exit indicates failure or incomplete qualification. Short runs are useful for
smoke testing and cannot qualify. Zero creation/deletion counters describe
observed TextGenHub operations, and cannot prove that an external actor made no
changes. Inspect the addressed conversations and record any external activity
before signing off.

## Acceptance checklist

| Check | Automated evidence | Windows qualification |
| --- | --- | --- |
| Concurrent handles and independent registry updates | multi-conversation tests | Observe both conversations |
| Same identity exclusion and duplicate rejection | persistent and multi-conversation tests | Verify nonce turns |
| Restart and cached retrieval | recovery and endurance fault tests | Caller and browser interruption |
| Isolation and redaction | deterministic tests | Review health and report |
| Eight-hour cadence and uninterrupted operation | runner decision tests | Required live run |
| Provider restrictions and unavailable service | T2 fault injection | Record if encountered |
| T1/T2 live acceptance | See persistent-recovery.md | Required separately |

Implementation completion and green CI do not establish overnight acceptance.
Final qualification remains pending until a real Windows-host report passes
and its evidence is reviewed.

## Windows live smoke evidence (2026-12-18)

The merged candidate passed a short run with two distinct test conversations on
one authenticated Chrome session. The report recorded 2 submitted, 2 completed,
2 successful retrievals, 1 detected and recovered caller interruption, and zero
identity violations, duplicate submissions, lost responses, restrictions or
outages. An earlier attempt was blocked by an outstanding request; the existing
requests were reconciled without replay before the successful smoke run.
The report verdict is incomplete because the duration and browser fault criteria
were not met. The browser contained unrelated tabs, so it was left open.
The eight-hour qualification and browser restart acceptance remain pending.
