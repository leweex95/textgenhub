# Set B Windows qualification

Use Windows 10/11, PowerShell 7, Python 3.13, Node 22.12 or newer, Poetry,
Git and Chrome. Use a clean checkout of the exact candidate SHA. Install
dependencies and sign in to a dedicated TextGenHub Chrome profile. Choose two
existing test conversations that may receive prompts. The recovery and
endurance steps close the entire dedicated browser once. Do not use a profile
with other clients. The persistent provider closes all other tabs in the
verified profile, including unrelated and extension tabs, and keeps one
addressed ChatGPT tab. Use a profile whose tabs may be closed. Obtain permission
for the prompts and respect provider limits.

~~~powershell
git rev-parse HEAD
git status --short
poetry install
npm.cmd ci
poetry run textgenhub sessions list
# If needed, initialize a dedicated profile and complete sign-in.
poetry run textgenhub sessions init --index 0
./tests/windows-set-b-qualification.ps1 -Mode Preflight
$a = Read-Host 'First dedicated test conversation URL'
$b = Read-Host 'Second dedicated test conversation URL'
$urls = @($a, $b)
$checkpoint = "$env:LOCALAPPDATA\textgenhub\qualification\overnight.json"
./tests/windows-set-b-qualification.ps1 -Mode Recovery -ConversationUrl $urls -Session 0 -DedicatedProfileConfirmed
./tests/windows-set-b-qualification.ps1 -Mode Endurance -ConversationUrl $urls -Session 0 -Checkpoint $checkpoint -DedicatedProfileConfirmed
~~~

Recovery appends test prompts and verifies caller death after submission and
after durable completion. It closes the dedicated browser between submission
and retrieval, reconnects to the original profile, and closes it again before
cached delivery. It also runs the
deterministic combined boundary suite. The live test cannot force a crash at
the provider's exact acknowledgement or extraction boundary. Those boundaries
are exercised with a simulated browser and real child processes.

In another window, monitor without touching the browser.

~~~powershell
$checkpoint = "$env:LOCALAPPDATA\textgenhub\qualification\overnight.json"
./tests/windows-set-b-qualification.ps1 -Mode Monitor -Checkpoint $checkpoint
~~~

To stop, press Ctrl+C once in the runner window and wait for it to return.
Inspect the checkpoint and original conversations before resuming.

~~~powershell
Get-Content -Raw -LiteralPath $checkpoint | ConvertFrom-Json
./tests/windows-set-b-qualification.ps1 -Mode Endurance -Checkpoint $checkpoint -Resume -DedicatedProfileConfirmed
./tests/windows-set-b-qualification.ps1 -Mode Review -Checkpoint $checkpoint
Get-ComputerInfo | Select-Object WindowsProductName, WindowsVersion
node --version
python --version
~~~

The qualification wrapper runs a supervisor that retries crashed workers up to
twice from the existing checkpoint. It does not retry an incomplete verdict
or a user interrupt. An operator resume counts as a manual intervention.
An external unattended supervisor may use
`-Resume -AutomaticResume -SupervisorConfirmed` only when it actually
restarts the process without operator action. The flag is a supervisor
attestation. Record supervisor logs alongside the report. An interrupted or
manually resumed run may be useful for recovery evidence while remaining
ineligible for an unattended pass. Start a new checkpoint for a new run.

Require exit zero, a matching testedCommit, at least 28,800 elapsed seconds,
two identities, matching request counts, both fault types, and no violations,
restrictions, outages or gaps. Retain the report, private checkpoint, Windows
and Chrome versions, SHA and operator/supervisor logs. Review the addressed
conversations. Keep the registry and browser profile private.

Completion requires the current UI's final-assistant container and final-response
marker, or an explicit `finished_successfully` message status with an end-turn
marker, plus stable text and no active stop control. If the deployed UI lacks
those markers, the provider returns
`submission_outcome_uncertain` with `completion_unverified`. Do not replay.
The host test must establish whether the current UI exposes the marker.
Provider outages, expiry, usage limits and context exhaustion are tested by
injection. Record actual occurrences without inducing or bypassing them.

Scope is limited to addressed identities and visible dedicated-profile tabs at
observation times. A transient external creation/deletion between observations
cannot be proven absent. Unavailable identities produce a coverage gap, not
proof of deletion. Duplicate checks count matching observed user turns.
