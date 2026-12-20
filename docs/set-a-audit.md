# Set A release acceptance audit

Baseline `992224e780dfb2da87c2cf946df7a3f857869132` (v3.2.0). Findings below refer to that commit unless marked **fix**. The working-tree fixes require a new CI run and do not retroactively change the release.

## Evidence and scope

- [T1 PR 110](https://github.com/leweex95/textgenhub/pull/110), [T2 PR 112](https://github.com/leweex95/textgenhub/pull/112), [T3 PR 113](https://github.com/leweex95/textgenhub/pull/113), [DOM fix 114](https://github.com/leweex95/textgenhub/pull/114), [release 115](https://github.com/leweex95/textgenhub/pull/115).
- Exact baseline push: [Tests](https://github.com/leweex95/textgenhub/actions/runs/50349611874), [dependency/version check](https://github.com/leweex95/textgenhub/actions/runs/50349611853), both successful. [Release](https://github.com/leweex95/textgenhub/releases/tag/v3.2.0).
- Local Node suite 36 passed and Python 44 passed, 1 integration deselected with plugin autoload disabled. Default local pytest collection failed due to incompatible installed pytest-asyncio. Poetry lock check passed. The baseline npm dry run included nested node_modules on this device.
- Historical Windows evidence is recorded in [windows-conversation-acceptance.md](windows-conversation-acceptance.md) and [multi-conversation-endurance.md](multi-conversation-endurance.md). These are written summaries. No eight-hour report or browser-restart acceptance result was supplied. No fresh authenticated browser operation was performed in this audit.
- After fixes, the local Python suite passed 44 tests with one integration test deselected. The Node suite passed 38 tests, followed by a separate successful run of the added identity regression. Poetry lock and build passed; a wheel was installed without dependencies in a temporary directory and its public imports succeeded. Modified Python files passed flake8. The wheel contained 52 files and no nested node_modules.
- Fresh CI results for the fixes are tracked on [PR 116](https://github.com/leweex95/textgenhub/pull/116). Baseline green checks do not certify the fixes.
- PASS means the stated scope was verified by the listed evidence. Simulation is explicitly identified. BLOCKED requires external live evidence. NOT TESTED means no meaningful evidence was found. FAIL identifies a demonstrated deficiency.

## Matrix reference key

Paths below are relative to the repository root. Tests exercise real subprocesses and file locks where indicated; synthetic DOM observations cannot establish remote behavior.

- CLI = `src/textgenhub/webui/chatgpt/conversation_cli.js`
- Store = `src/textgenhub/webui/chatgpt/lib/conversation-store.js`
- Life = `src/textgenhub/webui/chatgpt/lib/request-lifecycle.js`
- DOM = `src/textgenhub/webui/chatgpt/lib/conversation-dom.js`
- Lock = `src/textgenhub/webui/chatgpt/lib/attempt-lock.js`
- Health = `src/textgenhub/webui/chatgpt/lib/conversation-health.js`
- Python = `src/textgenhub/webui/chatgpt/conversation.py`
- Args = `src/textgenhub/cli.py`
- Runner = `src/textgenhub/endurance.py`
- Browser = `src/textgenhub/webui/chatgpt/endurance-browser.js`
- P = `tests/persistent-conversation.test.js`
- R = `tests/persistent-recovery.test.js`
- M = `tests/multi-conversation.test.js`
- D = `tests/chatgpt-transcript-dom.test.js`
- E = `tests/test_endurance.py`
- W = `tests/webui/test_conversation_recovery.py`
- I = `tests/webui/test_persistent_conversation.py`
- T1 script = `tests/windows-persistent-conversation.ps1`
- T2 script = `tests/windows-conversation-recovery.ps1`, `tests/windows-recovery-client.py`
- T3 script = `tests/windows-conversation-endurance.ps1`
- Guide = `docs/multi-conversation-endurance.md`; Recovery guide = `docs/persistent-recovery.md`; Windows guide = `docs/windows-conversation-acceptance.md`

ID | Requirement | Status | Evidence type | Source / test | Observed result | Remaining gap
---|---|---|---|---|---|---
T1.01 | Explicit creation | PASS | automated, inspection | Store.createHandle; P identity test; I | Local handle allocated | Remote ID assigned on first submission
T1.02 | Attach URL or ID | PASS | automated, historical live | Store.attachHandle; P attachment test; T1 script | Valid IDs accepted; historical manual attachment reported | No fresh live evidence
T1.03 | Verify exact target before submit | PASS | inspection, automated | CLI.openPage/snapshot; Store.assertIdentity; P; D | URL and role-bound transcript checked; fix adds atomic URL capture | Navigation after last check remains a UI race
T1.04 | Separate submit and retrieve | PASS | automated, historical live | Python.submit/retrieve; R persisted-response test; T1 script | Separate processes read cached response | Live evidence historical
T1.05 | Durable unique request ID | PASS | automated | Life.prepareRequest; R replay test | Existing ID refused after reload | Uniqueness scoped to conversation
T1.06 | Persist identity and pending state | PASS | automated | CLI transaction/save; M simultaneous registry test; R persisted-response test | Registry survives subprocesses | Local filesystem required
T1.07 | Restore after browser restart | BLOCKED | inspection, historical live | CLI.connected/openPage; Recovery guide | Reconnection path exists | Dedicated browser restart required
T1.08 | No substitute for unavailable target | PASS | inspection, automated | CLI.openPage; Store.assertIdentity; P; R | Explicit ID path opens only addressed URL; mismatch fails | Live unavailable target untested
T1.09 | No automatic deletion | PASS | inspection | CLI.main; Store; T1 script | Persistent path contains no delete operation | External deletion outside scope
T1.10 | Disconnect preserves state | PASS | automated | CLI disconnect; M simultaneous registry test | Handle retained, connected flag cleared | Remote live check historical
T1.11 | Python and CLI | PASS | automated | Python; Args conversation parser; I; R persisted-response test | Interfaces invoke distinct operations | Browser required for submit
T1.12 | Legacy compatibility | PASS | automated | `tests/release-package.test.js`; `tests/chatgpt-scrape.test.js`; `tests/test_release_compatibility.py` | Public exports and existing regressions passed | Live other providers excluded
T1.13 | Invalid identity fails safely | PASS | automated, inspection | P attachment/identity tests; D missing containers; CLI.snapshot | Invalid domain and mismatch rejected | Fix adds atomic URL capture
T1.14 | Windows instructions and script | PASS | documentation, historical live | Windows guide; T1 script | Prerequisites and PASS condition documented | Fresh run not performed
T2.01 | Long deadlines | PASS | automated | Python.wait; R long-generation test | 24-hour default and configurable timeout | Actual long workload untested
T2.02 | Healthy generation remains active | PASS | fault injection | Life.inspectTurns; R long-generation test | Simulated hour remains generating | UI pause heuristic
T2.03 | Persist before submission | PASS | inspection | CLI submit; Life.transition | Prepared and uncertain journal fsynced before Enter | Exact crash boundary lacks end-to-end injection
T2.04 | Explicit states | PASS | automated | Life.STATES/transition; R | Transition history and observations machine-readable | Transient observations separate from lifecycle state
T2.05 | Uncertain outcome distinct | PASS | automated | Life.inspectTurns; R interrupted submission test | Unmatched turn stays uncertain | No actual remote crash injection
T2.06 | Reconcile original | PASS | simulated, historical live | Life.inspectTurns; R restart test; T2 script | Matching history required; historical caller recovery reported | Browser restart pending
T2.07 | Same ID cannot replay | PASS | automated | R persisted-response test; M alias conflict test | Fresh processes reject replay | Same registry required
T2.08 | Crash after submission | PASS | historical live, automated | T2 script submit-crash; R restart test | Historical child exit 73 recovered | Crash occurs after acknowledgement
T2.09 | Crash after completion | PASS | historical live, automated | T2 script wait-crash; R persisted-response test | Historical child exit 74 recovers cached response | Before local persistence boundary untested
T2.10 | Cached response survives restart | PASS | automated, historical live | R persisted-response test; T2 script | Separate Node process retrieves stored result | None for tested path
T2.11 | Reconnect exact target | BLOCKED | inspection, simulated | CLI.connected/openPage; R restart test | Policy reconnects; synthetic restored turns | Live browser disconnect required
T2.12 | Browser restart preserves identity | BLOCKED | inspection | CLI.connected; Browser | Addressed URL retained in registry | No live restart evidence
T2.13 | Backoff bounded | PASS | fault injection | Life.recordOutage/retryDelay; R classification test | Synthetic breaker yields delay | Real outage untested
T2.14 | Breaker stops failures | PASS | fault injection | Life.recordOutage; R classification test; Python.wait | Threshold and poll limit exercised | Per-conversation breaker
T2.15 | Authentication explicit | PASS | fault injection | Life.classifyProblem; R classification test; W | Login error classified | Live expiration untested
T2.16 | Usage limit respected | PASS | fault injection | DOM; Life.inspectTurns; R classification test | Synthetic limit returned without replay | Real provider alert untested
T2.17 | Unavailable target not replaced | PASS | inspection, simulated | CLI.openPage; R classification test | Existing URL path never creates fresh chat | Live unavailable target untested
T2.18 | Context exhaustion distinct | PASS | fault injection | DOM; R classification test | Explicit alert state retained | English alert heuristics; live untested
T2.19 | Unknown failure honest | PASS | automated | Life.classifyProblem/inspectTurns; R | Ambiguous history remains uncertain | Browser errors broadly mapped to service unavailable
T2.20 | Malformed response not completed | PASS | fault injection | D missing container test; R classification test | Unknown roles and malformed snapshots rejected | Stable partial text without stop control can resemble completion
T2.21 | Stale ownership safe | PASS | automated | R dead-owner lock test; `tests/chatgpt-attempt-lock.test.js` | Real dead process lock archived only for matching owner | Legacy locks may need operator
T2.22 | Journal safety retained | PASS | automated | R persisted-response/dead-owner tests; M alias conflict | Replay blocked and journal retained | Exact Enter crash not injected
T2.23 | Python and CLI recovery | PASS | automated | Python.reconcile/wait; Args; W; R | Read-only reconciliation exposed | Python tests mock transport
T2.24 | Windows recovery script coverage | FAIL | documentation, inspection | T2 script; Recovery guide | Covers caller crash and cached delivery only | Browser crash, outage, expiry, limit and context need separate tests
T3.01 | Two independent conversations | PASS | automated, historical live | M; Guide historical smoke | Two handles and historical two-chat smoke | Overnight pending
T3.02 | Shared authenticated session | PASS | historical live, inspection | CLI browser lock; Guide historical smoke | Two chats shared session | No live concurrent stress
T3.03 | Independent state and history | PASS | automated | M simultaneous registry test; R | Separate records persisted | None for local scope
T3.04 | No wrong-target submission | PASS | inspection, automated | CLI.openPage/snapshot; P; D | URL checked at submit; fix binds snapshot URL | Atomic browser click cannot be guaranteed
T3.05 | No wrong-target extraction | PASS | inspection, simulated | CLI.snapshot; Life.inspectTurns; R history test | Baseline and prompt matched; fix binds URL to DOM | Real UI can change
T3.06 | Serialize shared browser | PASS | automated, inspection | CLI browser lock; Lock; `tests/chatgpt-attempt-lock.test.js` | Exclusive file lock exercised | Shared session port required
T3.07 | Concurrent callers safe | PASS | automated | M simultaneous registry and alias conflict tests | Subprocess registry updates retained | Browser concurrency stress untested
T3.08 | Independent progress | PASS | automated | M independent lock test | Other handle progresses while one locked | Shared browser serializes DOM work
T3.09 | Shared account restrictions | NOT TESTED | inspection | DOM; CLI; Python.wait | Each poll observes its own UI | No account-wide propagation test or shared restriction cache
T3.10 | Restart persistence | BLOCKED | automated, historical live | R persisted-response test; CLI.connected | Client restart verified locally | Browser restart pending
T3.11 | Operational CLI | PASS | automated, inspection | Args conversation parser; M; R | List, health, status and reconcile implemented | No live browser check in CI
T3.12 | Redacted diagnostics | PASS | automated, inspection | Health.diagnostic; M redaction test | Allowlisted codes and hashed IDs | CLI errors and legacy logging require separate care
T3.13 | Integration contract | PASS | documentation, automated | Guide; Python; I | Interface and persistence documented | Example requires caller-provided URLs
T3.14 | Provider boundary | PASS | inspection | Runner; Python; CLI | Transport and qualification only | None identified
T3.15 | Windows harness | PASS | documentation, inspection | Runner; T3 script; Guide | Executable entry points present | Full qualification pending
T3.16 | Two conversations | PASS | automated, historical live | E; Guide historical smoke | Two distinct identities required | Long run pending
T3.17 | Configurable cadence and duration | PASS | automated, inspection | Runner.main; E | Python CLI configurable; PowerShell fixed eight hours | PowerShell exposes interval only
T3.18 | Submit, monitor, retrieve | PASS | historical live, inspection | Runner.run; Guide historical smoke | Two nonce responses retrieved | Overnight pending
T3.19 | Controlled interruptions | BLOCKED | inspection, historical live | Runner.submit/close_browser; Browser | Caller interruption historical; browser close guarded | Dedicated browser interruption untested
T3.20 | Identity verification | PASS | automated | E identity mismatch test; CLI.snapshot | Mismatch isolated in simulated runner | Live restart untested
T3.21 | Duplicate and conversation change detection | FAIL | inspection | Health; Life.inspectTurns; Runner.run | Baseline counts local transitions, not remote turns; creation/deletion counters are scoped to own operations | Fix records observed matching turns; external changes not fully audited
T3.22 | Retrieval recovery metrics | PASS | automated, historical live | E; Runner.recover; Guide historical smoke | Success/failure tracked on tested paths | Failure classification incomplete for early exceptions
T3.23 | Resume evidence | PASS | automated, inspection | E resume test; Runner.save | Intent reconciled without replay | Fix requires same clean source commit on resume
T3.24 | Complete report | FAIL | inspection | Runner.main | Baseline lacked tested commit and elapsedSeconds | Fix adds fields; no live report yet
T3.25 | Machine verdict | PASS | automated | E verdict test; Runner.verdict | Bad metrics and insufficient duration rejected | Depends on observed metrics
T3.26 | No short-run pass | PASS | automated | E verdict test; Runner.verdict | Short duration rejected | Fix also gates source identity and recent sampling
T3.27 | Windows commands | FAIL | documentation, inspection | Guide; T3 script | Launch, monitor and resume documented | Stop instruction and Set B evidence review need explicit guidance

## Adversarial boundary review

Scenario | Evidence | Result and limitation
---|---|---
1. Before submission | CLI prepared/uncertain transitions; R | Inspection establishes write ordering. No process killed at this exact boundary.
2. After Enter before acknowledgement | R interrupted-turn test; Lock dead-owner test | Synthetic turn matching and real lock-owner death tested separately. Combined browser boundary remains unverified.
3. During generation | R long-generation test; T2 script | Simulated generation and historical caller crash covered. Live in-flight browser crash pending.
4. After remote completion before retrieval | T2 script; R restart test | Historical caller crash and synthetic remote turns covered.
5. After retrieval before completion persistence | R persisted-response test | Cached retrieval covered. Exact extraction/write crash not injected.
6. Restart uncertain | R interrupted-turn test; M alias conflict test | Synthetic reconciliation and real registry replay refusal covered.
7. Same ID twice | R persisted-response test; M alias conflict test | Fresh processes refuse replay.
8. Concurrent same conversation | M alias conflict test; Lock tests | Exclusion and replay refusal tested; simultaneous browser submissions not exercised.
9. Independent conversations | M simultaneous registry and independent lock tests | Real process isolation tested locally; historical shared-session smoke recorded.
10. Unexpected navigation | P snapshot identity test (fix); D | Wrong URL rejected by identity helper. No live navigation race injected.
11. Inaccessible original | CLI.openPage; R classification test | Synthetic state and code inspection. Live inaccessible conversation pending.
12. Corrupt state | M truncated registry test (fix) | Real subprocess refuses mutation of truncated file. Semantically corrupt but valid JSON is not comprehensively validated.
13. Transient and sustained failures | R breaker test; W | Synthetic clock and mocked Python status exercised. No real outage injection.
14. Authentication and limits | R classification test; D; W | Synthetic error classifications exercised. Real provider behavior remains unverified.

The Python wrapper tests in I and W mock the transport. They verify argument
routing and polling policy only. The runner tests in E use fake clients and
cannot establish browser safety. R tests exercise lifecycle functions directly;
its cached retrieval and dead-lock tests also launch real processes. M tests
exercise real registry transactions but do not simulate a complete browser.
D launches real headless Chromium with synthetic HTML. None of these tests
establishes live provider recovery or eight-hour stability.

## Findings and readiness

The baseline omitted commit and elapsed time from reports, counted submission
state transitions instead of observed duplicate user turns, and could include
nested dependencies in packages on this device. The fixes add report provenance,
sampling continuity gates, observed turn counts, package exclusions and
regressions. URL and transcript are now captured together to reduce navigation
races. The local historical smoke report was independently read and reports
2 completed and retrieved, one recovered caller interruption, and an
`incomplete` verdict after approximately 33 seconds. Its earlier failed
attempt is retained separately. No browser fault or overnight pass was recorded.

T1 implementation acceptance is **conditional** on the documented browser
restart check. T2 implementation acceptance is **conditional** on missing
boundary fault injections and expanded Windows recovery coverage. T3
implementation acceptance is **conditional** on qualification evidence and
remaining shared-account and external-change observability gaps. T1–T3 Windows
production acceptance is **BLOCKED** pending the eight-hour dedicated-profile
run and review. See the [Set B commands](multi-conversation-endurance.md) and
[recovery commands](persistent-recovery.md). Provider restrictions and outages
must be recorded if encountered. Never bypass them to obtain a pass.
