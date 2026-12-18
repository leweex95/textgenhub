<#+
.SYNOPSIS
Manual acceptance check for persistent ChatGPT conversations on Windows.
.DESCRIPTION
Requires an authenticated TextGenHub-managed Chrome profile and performs one
visible, non-deleting prompt in the explicitly supplied existing conversation.
Run only against a conversation suitable for an added test turn.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)] [string] $ConversationUrl,
    [int] $Session = 0,
    [string] $Poetry = 'poetry'
)
$ErrorActionPreference = 'Stop'

if ($ConversationUrl -notmatch '^https://chatgpt\.com/c/[a-f0-9-]+/?$') {
    throw 'ConversationUrl must be an exact https://chatgpt.com/c/<conversation-id> URL.'
}
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $repo
try {
    $env:TEXTGENHUB_ACCEPTANCE_NONCE = [guid]::NewGuid().ToString()
    $prompt = "Reply with exactly this token and nothing else: TGH_ACCEPT_$($env:TEXTGENHUB_ACCEPTANCE_NONCE)"

    # Attach to the manually opened conversation; each CLI call is a new process.
    $attach = & $Poetry run textgenhub conversation attach $ConversationUrl --session $Session | ConvertFrom-Json
    if (-not $attach.handle) { throw 'Attach did not return a handle.' }
    $handle = $attach.handle
    $requestId = [guid]::NewGuid().ToString()

    & $Poetry run textgenhub conversation submit --handle $handle --request-id $requestId --prompt $prompt | Out-Host
    $deadline = (Get-Date).AddMinutes(3)
    do {
        Start-Sleep -Seconds 3
        $status = & $Poetry run textgenhub conversation status --handle $handle --request-id $requestId | ConvertFrom-Json
        if ($status.conversationId -ne ($ConversationUrl.TrimEnd('/').Split('/')[-1])) {
            throw 'The attached conversation identity changed.'
        }
    } while ($status.status -ne 'complete' -and (Get-Date) -lt $deadline)
    if ($status.status -ne 'complete') { throw "Generation did not complete; final status: $($status.status)" }

    $response = & $Poetry run textgenhub conversation retrieve --handle $handle --request-id $requestId
    if (($response -join "`n") -notmatch [regex]::Escape("TGH_ACCEPT_$($env:TEXTGENHUB_ACCEPTANCE_NONCE)")) {
        throw 'Retrieved response did not contain the exact nonce token.'
    }
    & $Poetry run textgenhub conversation disconnect --handle $handle | Out-Host
    Write-Host "PASS: persistent request $requestId completed in $($status.conversationId)."
}
finally { Pop-Location }
