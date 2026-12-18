[CmdletBinding()]
param(
    [string] $ConversationUrl,
    [int] $Session = 0,
    [string] $Poetry = 'poetry',
    [switch] $Live
)
$ErrorActionPreference = 'Stop'
Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
try {
    & node .\node_modules\mocha\bin\mocha.js tests/persistent-recovery.test.js --timeout 120000
    if ($LASTEXITCODE -ne 0) { throw 'Offline recovery tests failed.' }
    Write-Host 'PASS: deterministic recovery tests.'
    if (!$Live) { return }
    if ($ConversationUrl -notmatch '^https://chatgpt\.com/c/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/?$') {
        throw 'Supply an exact ChatGPT conversation URL for live acceptance.'
    }
    $evidence = Join-Path ([System.IO.Path]::GetTempPath()) ('tgh-recovery-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $evidence | Out-Null
    $record = Join-Path $evidence 'request.json'
    & $Poetry run python tests/windows-recovery-client.py submit-crash $record $ConversationUrl $Session
    if ($LASTEXITCODE -ne 73) { throw 'Submission did not reach the controlled caller crash. Inspect state before retrying.' }
    & $Poetry run python tests/windows-recovery-client.py wait-crash $record
    if ($LASTEXITCODE -ne 74) { throw 'Completion was not verified. Inspect the saved request before retrying.' }
    $result = & $Poetry run python tests/windows-recovery-client.py retrieve $record | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$result.tokenVerified) { throw 'Recovered response did not contain the token.' }
    Write-Host "PASS: caller crash and interrupted delivery recovered. Evidence: $evidence"
}
finally { Pop-Location }
