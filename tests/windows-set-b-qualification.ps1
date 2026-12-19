[CmdletBinding()]
param(
    [ValidateSet('Preflight','Recovery','Endurance','Monitor','Review')]
    [string]$Mode = 'Preflight',
    [string[]]$ConversationUrl,
    [int]$Session = 0,
    [string]$Checkpoint = "$env:LOCALAPPDATA\textgenhub\qualification\overnight.json",
    [switch]$DedicatedProfileConfirmed,
    [switch]$Resume,
    [switch]$AutomaticResume,
    [switch]$SupervisorConfirmed
)
$ErrorActionPreference = 'Stop'
Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
try {
    if ($Mode -eq 'Preflight') {
        git rev-parse HEAD
        if ($LASTEXITCODE -ne 0) { throw 'Git checkout required.' }
        if (git status --porcelain --untracked-files=no) { throw 'Use a clean checkout.' }
        npm.cmd test
        if ($LASTEXITCODE -ne 0) { throw 'Node tests failed.' }
        poetry run python -m pytest -m 'not integration'
        if ($LASTEXITCODE -ne 0) { throw 'Python tests failed.' }
        & .\tests\windows-conversation-recovery.ps1
        if ($LASTEXITCODE -ne 0) { throw 'Recovery tests failed.' }
        poetry run textgenhub sessions list
        if ($LASTEXITCODE -ne 0) { throw 'Session inspection failed.' }
    } elseif ($Mode -eq 'Recovery') {
        if (!$DedicatedProfileConfirmed -or $ConversationUrl.Count -lt 1) {
            throw 'Supply a dedicated profile confirmation and one test conversation.'
        }
        & .\tests\windows-persistent-conversation.ps1 -ConversationUrl $ConversationUrl[0] -Session $Session
        if ($LASTEXITCODE -ne 0) { throw 'Persistent conversation check failed. Inspect before retrying.' }
        & .\tests\windows-conversation-recovery.ps1 -Live -ConversationUrl $ConversationUrl[0] -Session $Session -InterruptBrowser -DedicatedProfileConfirmed
        if ($LASTEXITCODE -ne 0) { throw 'Browser recovery check failed. Inspect the saved request.' }
    } elseif ($Mode -eq 'Endurance') {
        if (!$DedicatedProfileConfirmed) { throw 'Dedicated profile confirmation required.' }
        if ($AutomaticResume -and (!$Resume -or !$SupervisorConfirmed)) {
            throw 'Automatic resume requires an unattended supervisor confirmation.'
        }
        $options = @{ Checkpoint = $Checkpoint; InterruptBrowser = $true; DedicatedProfileConfirmed = $true }
        if ($Resume) { $options.Resume = $true }
        else { $options.ConversationUrl = $ConversationUrl; $options.Session = $Session }
        $options.Supervise = $true
        if ($AutomaticResume) { $options.AutomaticResume = $true }
        & .\tests\windows-conversation-endurance.ps1 @options
        if ($LASTEXITCODE -ne 0) { throw 'Qualification incomplete or failed. Review the report.' }
    } elseif ($Mode -eq 'Monitor') {
        & .\tests\windows-conversation-endurance.ps1 -Checkpoint $Checkpoint -Monitor
    } elseif ($Mode -eq 'Review') {
        $report = Get-Content -LiteralPath "$Checkpoint.report.json" -Raw | ConvertFrom-Json
        $sha = (git rev-parse HEAD).Trim()
        $report | ConvertTo-Json -Depth 8
        if ($report.verdict -ne 'pass' -or $report.testedCommit -ne $sha -or $report.elapsedSeconds -lt 28800) {
            throw 'Report does not qualify this commit.'
        }
        Write-Host 'Report gates passed. Review host evidence and scope limitations before signing off.'
    }
} finally { Pop-Location }
