$ErrorActionPreference = 'Stop'

function Read-HookInput {
    $raw = @($input) -join "`n"
    if ([string]::IsNullOrWhiteSpace($raw)) {
        $raw = [Console]::In.ReadToEnd()
    }
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return $null
    }
    return $raw | ConvertFrom-Json
}

function Write-HookJson($payload) {
    $payload | ConvertTo-Json -Compress
}

function Deny-Command([string]$message) {
    Write-HookJson @{
        permission = 'deny'
        user_message = $message
        agent_message = $message
    }
    exit 0
}

$hook = Read-HookInput
$command = ''
if ($hook -and $hook.command) {
    $command = [string]$hook.command
}

$normalized = $command.ToLowerInvariant()

if ($normalized -match '(^|[^a-z])gh(\.exe)?\s+pr\s+merge\b' -or $normalized -match '(^|[^a-z])gh(\.exe)?\s+merge\b') {
    Deny-Command 'Songly agents may not merge pull requests. Leave merge to a human after review and CI.'
}

if ($normalized -match 'git(\.exe)?\s+push\b[^\n]*\bmain\b') {
    Deny-Command 'Songly agents may not push to main. Open a pull request into ai-agents instead.'
}

if ($normalized -match 'git(\.exe)?\s+(checkout|switch)\s+main\b') {
    Deny-Command 'Songly agents may not switch to main. Keep implementation work on a separate branch and worktree.'
}

if ($normalized -match 'git(\.exe)?\s+(branch\s+(-f|--force)\s+main\b|update-ref\s+refs/heads/main\b)') {
    Deny-Command 'Songly agents may not modify main. Use a separate branch and worktree.'
}

$currentBranch = ''
try {
    $currentBranch = (git rev-parse --abbrev-ref HEAD 2>$null).Trim()
} catch {
    $currentBranch = ''
}

if ($currentBranch -eq 'main') {
    if ($normalized -match 'git(\.exe)?\s+(commit|merge|rebase|reset|cherry-pick|revert|push|clean)\b') {
        Deny-Command 'Songly agents may not modify main. Use a separate branch and worktree.'
    }
}

Write-HookJson @{ permission = 'allow' }
exit 0
