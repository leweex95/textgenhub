# Set A final candidate acceptance matrix

This matrix describes the corrected PR #116 head containing this file. The
exact head SHA and CI links are recorded in the PR and delivery report. The
original baseline and its findings remain in [set-a-audit.md](set-a-audit.md).
PASS refers to the listed evidence scope. BLOCKED requires a real authenticated
Windows host. Set B has not passed.

## Evidence key

- CLI = `src/textgenhub/webui/chatgpt/conversation_cli.js`
- Python = `src/textgenhub/webui/chatgpt/conversation.py`
- Life = `src/textgenhub/webui/chatgpt/lib/request-lifecycle.js`
- DOM = `src/textgenhub/webui/chatgpt/lib/conversation-dom.js`
- Store = `src/textgenhub/webui/chatgpt/lib/conversation-store.js`
- Account = `src/textgenhub/webui/chatgpt/lib/account-restrictions.js`
- Health = `src/textgenhub/webui/chatgpt/lib/conversation-health.js`
- Lock = `src/textgenhub/webui/chatgpt/lib/attempt-lock.js`
- Runner = `src/textgenhub/endurance.py`; Args = `src/textgenhub/cli.py`
- Boundary = `tests/persistent-boundary.test.js`, using
  `tests/fixtures/browser-loader.mjs`, `fake-browser.mjs` and
  `crash-before-commit.cjs`. Real CLI processes, locks and registry are used;
  the remote browser is simulated.
- Recovery = `tests/persistent-recovery.test.js`
- DOM test = `tests/chatgpt-transcript-dom.test.js` with headless Chromium and synthetic HTML
- Multi = `tests/multi-conversation.test.js`
- Endurance = `tests/test_endurance.py`
- Wrapper = `tests/webui/test_conversation_recovery.py` and
  `tests/webui/test_persistent_conversation.py`
- Windows = `tests/windows-set-b-qualification.ps1`,
  `tests/windows-persistent-conversation.ps1`,
  `tests/windows-conversation-recovery.ps1`,
  `tests/windows-recovery-client.py` and
  `tests/windows-conversation-endurance.ps1`
- Plan = `docs/set-b-qualification.md`

ID | Requirement | Status | Evidence type | Source / test | Observed result | Remaining gap
---|---|---|---|---|---|---
T1.01 | Explicit creation | PASS | automated | Store.createHandle; Wrapper; `tests/persistent-conversation.test.js` | Durable handle allocated | Remote ID assigned on first prompt
T1.02 | Attach URL or ID | PASS | automated | Store.attachHandle; `tests/persistent-conversation.test.js` | Valid identifiers accepted, foreign domains rejected | Live manual chat in Set B
T1.03 | Verify target before submission | PASS | fault injection | CLI.openPage/snapshot; Boundary wrong navigation | Wrong snapshot rejected | UI navigation after final check remains possible
T1.04 | Separate submit and retrieve | PASS | automated | Python.submit/retrieve; Boundary crash after extraction | Separate process retrieves saved answer | Live UI in Set B
T1.05 | Unique persistent request ID | PASS | fault injection | Life.prepareRequest; Boundary replay tests | Repeat ID refused after crash | Unique within conversation
T1.06 | Persist identity and pending state | PASS | fault injection | CLI transaction; Boundary after-submit | Fresh process reads original journal | Local atomic filesystem required
T1.07 | Restore after browser restart | BLOCKED | simulated | CLI.connected/openPage; Boundary reconnect | Transport reconnects without replay in simulation | Real dedicated browser restart
T1.08 | No substitute on unavailability | PASS | fault injection | CLI.openPage; Boundary inaccessible target | No new chat or submission on 404 | Live inaccessible chat optional
T1.09 | No automatic deletion | PASS | inspection, fault injection | CLI persistent commands; Boundary remote counters | No delete path exercised | External activity outside scope
T1.10 | Disconnect preserves state | PASS | automated | Multi registry test | Handle and requests retained | Remote state in Set B
T1.11 | Python and CLI interfaces | PASS | automated | Python; Args; Wrapper; Boundary | Separate operations invoked | Live UI in Set B
T1.12 | Legacy compatibility | PASS | automated | `tests/release-package.test.js`, `tests/test_release_compatibility.py`, `tests/chatgpt-scrape.test.js` | Existing exports and regressions pass | Live providers outside CI
T1.13 | Invalid identity fails safely | PASS | fault injection | Store; Boundary wrong navigation; `tests/persistent-conversation.test.js` | Invalid target and snapshot rejected | Live UI race remains
T1.14 | Windows acceptance instructions | PASS | documentation, inspection | Windows; Plan | Prerequisites, commands and expected results supplied | Execute on host
T2.01 | Long deadlines | PASS | automated | Python.wait; Recovery long generation | 24-hour default and configurable timeout | Real long workload in Set B
T2.02 | Healthy generation stays active | PASS | fault injection | Recovery; Boundary partial generation | Streaming remains generating | UI markers may change
T2.03 | Durable before submission | PASS | fault injection | CLI submit; Boundary before-submit | Journal uncertain before remote write | Real browser boundary in Set B
T2.04 | Explicit lifecycle | PASS | automated | Life.transition; Recovery; Boundary | State history and observations persisted | Transient observations separate
T2.05 | Distinguish uncertainty | PASS | fault injection | Boundary before/after submit | Unknown outcome blocks replay | None in simulated boundary
T2.06 | Reconcile original | PASS | fault injection | Boundary after-submit; Life.inspectTurns | One remote turn recovered | Live browser in Set B
T2.07 | Same ID never resubmits | PASS | fault injection | Boundary before/after submit; Multi alias conflict | Remote submission count unchanged | None in tested paths
T2.08 | Crash after submission | PASS | fault injection | Boundary after-submit; Windows recovery | Real child dies before acknowledgement persistence | Live caller crash in Set B
T2.09 | Crash before response persistence | PASS | fault injection | Boundary before-completion-commit | Child dies at registry rename; response recovered once | Live exact boundary cannot be forced safely
T2.10 | Cached response after restart | PASS | fault injection | Boundary extraction crash; Recovery separate process | Original response returned without submission | None in tested path
T2.11 | Reconnect exact target | BLOCKED | fault injection | Boundary offline/reconnect | Simulated transport reconnect succeeds | Real browser disconnection
T2.12 | Browser restart preserves identity | BLOCKED | inspection, fault injection | CLI.connected; Windows recovery | Original ID retained in simulated restart | Dedicated Chrome restart in Set B
T2.13 | Bounded backoff | PASS | fault injection | Boundary offline/reconnect; Recovery breaker | Outage returns bounded state and later recovers | Actual outage not induced
T2.14 | Break repeated failures | PASS | fault injection | Recovery breaker; Boundary offline | Persisted breaker stops repeated attempts | Actual outage not induced
T2.15 | Authentication explicit | PASS | fault injection | Boundary authentication propagation | State blocks other submissions | Real expiry in Set B if encountered
T2.16 | Usage limits respected | PASS | fault injection | Boundary usage-limit propagation | No submission while restricted | Real provider alert if encountered
T2.17 | Unavailable chat not replaced | PASS | fault injection | Boundary inaccessible target | Original returns unavailable, no new chat | Live unavailable target optional
T2.18 | Context exhaustion distinct | PASS | fault injection | DOM; Recovery classification | Explicit context state returned | English alert detection only
T2.19 | Unknown failures honest | PASS | fault injection | Life; Boundary before-submit and wrong navigation | Unverified outcome remains uncertain | Unknown UI may require operator review
T2.20 | Partial response never completed | PASS | fault injection | Recovery partial/empty test; DOM test terminal marker | Stable partial remains uncertain; explicit terminal marker required | Live UI marker compatibility in Set B
T2.21 | Stale ownership safe | PASS | fault injection | Boundary after-submit; Recovery dead-owner lock; Lock | Dead owner reconciled without replay | Legacy unverifiable locks remain blocked
T2.22 | Journal safety | PASS | fault injection | Boundary crash tests; Multi truncated registry | No duplicate or overwritten corrupt file | Semantic corruption outside tested cases
T2.23 | Recovery Python and CLI | PASS | automated | Python; Args; Wrapper; Boundary | Read-only reconciliation exposed | Wrapper tests mock transport
T2.24 | Windows recovery coverage | PASS | documentation, inspection | Windows; Plan; Boundary | Dedicated browser close and caller crashes executable; unsafe provider faults injected | Live Windows run required
T3.01 | Independent conversations | PASS | fault injection | Boundary concurrent submissions | Two original IDs receive their own prompts | Live shared session in Set B
T3.02 | Shared browser session | PASS | fault injection | Boundary concurrent submissions; Lock | Shared session serialized | Live shared browser in Set B
T3.03 | Separate histories | PASS | fault injection | Boundary after-submit and concurrent tests | Separate remote turns and journals | None in simulated scope
T3.04 | No wrong-target submit | PASS | fault injection | Boundary wrong navigation; CLI.snapshot | Mismatched URL refused | UI race after final check
T3.05 | No wrong-target extraction | PASS | fault injection | Boundary wrong navigation; Life history matching | No completion from wrong URL | None in simulated scope
T3.06 | Synchronize browser | PASS | fault injection | Boundary concurrent submissions; Lock | Real file locks serialize operations | Real browser stress in Set B
T3.07 | Concurrent callers safe | PASS | fault injection | Boundary concurrent submissions; Multi registry test | Exactly one same-chat submission | None in simulated scope
T3.08 | Independent progress | PASS | automated | Multi independent lock; Boundary concurrent test | Other conversation progresses | Shared browser operations serialize
T3.09 | Account restrictions propagate | PASS | fault injection | Account; Boundary auth and usage tests | Other conversation blocked until confirmed clear | Same profile or configured accountKey required
T3.10 | Restart persistence | BLOCKED | fault injection | Boundary crashes/reconnect; Windows | Client restart verified with durable state | Real browser restart
T3.11 | Operational CLI | PASS | automated | Args; CLI; Multi; Boundary | List, health, status and reconcile exercised | Browser status requires live session
T3.12 | Redacted diagnostics | PASS | automated | Health.diagnostic; Multi redaction | Allowlisted events and hashed identifiers | Protect private registry and reports
T3.13 | Integration contract | PASS | documentation, automated | `docs/multi-conversation-endurance.md`; Python; Wrapper | Public operations and recovery documented | UI terminal marker limitation documented
T3.14 | Provider boundary | PASS | inspection | Runner; Python; CLI | No project-specific orchestration | None identified
T3.15 | Windows harness | PASS | documentation, inspection | Windows; Runner; Plan | Executable modes and arguments supplied | Actual host execution in Set B
T3.16 | Two conversations | PASS | automated | Endurance scope test; Runner | Two distinct identities checked | Overnight run pending
T3.17 | Configurable timing | PASS | automated, inspection | Runner.main; Endurance verdict | Duration and interval configurable | Qualification requires eight hours
T3.18 | Submit, monitor, retrieve | PASS | automated | Endurance scope test; Boundary | Runner and real CLI simulated end-to-end | Live provider in Set B
T3.19 | Controlled interruptions | BLOCKED | fault injection, inspection | Boundary; Windows; Runner | Caller crash and guarded browser close executable | Real dedicated Chrome restart
T3.20 | Identity verification | PASS | fault injection | Boundary wrong navigation; Endurance scope test | Wrong identity rejected | Live browser in Set B
T3.21 | Duplicate and change detection | PASS | fault injection | Boundary duplicate turn; Endurance scope test | Observed duplicate and visible new ID detected | Transient external changes unobservable
T3.22 | Retrieval recovery metrics | PASS | automated | Endurance resume and scope tests; Runner.recover | Success and failure tracked; missing evidence blocks pass | Live recovery in Set B
T3.23 | Durable progress | PASS | automated | Endurance resume and automatic recovery tests | Resume reconciles without replay; manual and supervisor modes distinct | Supervisor attestation requires logs
T3.24 | Complete report | PASS | automated, inspection | Runner.main/verdict; Endurance | Commit, elapsed time, counts, scope and gaps recorded | Real report in Set B
T3.25 | Machine verdict | PASS | automated | Endurance verdict and scope tests | Missing evidence and observed violations prevent pass | Scoped evidence only
T3.26 | No short-run pass | PASS | automated | Endurance verdict test | Short duration, missing commit or stale sampling rejected | Eight-hour evidence pending
T3.27 | Windows commands | PASS | documentation | Plan; Windows | Launch, monitor, stop, resume and review documented | Execute on host

## Remaining limitations

Completion requires an explicit terminal status and end-turn marker in the DOM. Without them, stable
text returns `completion_unverified`. A live host must establish whether the
current ChatGPT UI exposes the marker. Never replay an uncertain request.
Account grouping defaults to profile path. Set the same non-secret
`accountKey` in session entries for profiles using the same account. Clearing
a restriction requires operator confirmation of provider availability and an
authenticated profile check. Read-only recovery may still retrieve a completed
response while a restriction is recorded.

Creation/deletion evidence covers addressed identities and visible dedicated
profile tabs at observation times. It cannot prove the absence of transient
external changes. The runner reports missing evidence as null or a coverage
gap. Controlled browser closure occurs between operations. Provider expiry,
limits and outages are injected in CI and must be recorded if encountered live.

## Verdict

T1, T2 and T3 implementation gates are evaluated by the automated suites and
the scoped inspection above. Windows-only rows remain blocked until the
[Set B plan](set-b-qualification.md) produces real evidence. No overnight pass
or live completion-marker compatibility is claimed.
