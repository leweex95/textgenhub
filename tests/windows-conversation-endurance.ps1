[CmdletBinding()]
param(
    [string]$Checkpoint = "$env:LOCALAPPDATA\textgenhub\qualification\overnight.json",
    [string[]]$ConversationUrl,
    [int]$Session = 0,
    [int]$IntervalSeconds = 900,
    [switch]$Resume,
    [switch]$AutomaticResume,
    [switch]$Supervise,
    [switch]$InterruptBrowser,
    [switch]$DedicatedProfileConfirmed,
    [switch]$ManagedProfileAuthorized,
    [switch]$Monitor
)
$ErrorActionPreference = 'Stop'
if ($Monitor) {
    while ($true) {
        if (Test-Path -LiteralPath $Checkpoint) {
            $data = Get-Content -LiteralPath $Checkpoint -Raw | ConvertFrom-Json
            [pscustomobject]@{
                Updated = [DateTimeOffset]::FromUnixTimeSeconds([long]$data.updated).ToLocalTime()
                Submitted = $data.metrics.submitted
                Completed = $data.metrics.completed
                Retrieved = $data.metrics.retrievalSucceeded
                InterruptionsRecovered = $data.metrics.interruptionsRecovered
                Verdict = $data.verdict
            } | Format-List
        }
        Start-Sleep -Seconds 30
    }
}
$arguments = @('run', 'python', '-m', 'textgenhub.endurance', '--checkpoint', $Checkpoint)
if ($Resume) {
    $arguments += '--resume'
    if ($AutomaticResume) { $arguments += '--automatic-resume' }
} else {
    if ($AutomaticResume) { throw '-AutomaticResume requires -Resume.' }
    if ($ConversationUrl.Count -lt 2) { throw 'Supply at least two existing conversation URLs.' }
    foreach ($url in $ConversationUrl) { $arguments += @('--url', $url) }
    $arguments += @('--session', "$Session", '--interval', "$IntervalSeconds", '--duration', '28800')
}
if ($InterruptBrowser) { $arguments += '--interrupt-browser' }
if ($Supervise) { $arguments += '--supervise' }
if ($DedicatedProfileConfirmed) { $arguments += '--dedicated-profile-confirmed' }
if ($ManagedProfileAuthorized) { $arguments += '--managed-profile-authorized' }
& poetry @arguments
exit $LASTEXITCODE
