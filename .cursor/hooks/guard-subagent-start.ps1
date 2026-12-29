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

$hook = Read-HookInput
$branch = $null
if ($hook -and $hook.git_branch) {
    $branch = [string]$hook.git_branch
}

if ($branch -eq 'main') {
    Write-HookJson @{
        permission = 'deny'
        user_message = 'Songly agents may not work on main. Use a separate branch and worktree, and target pull requests at ai-agents.'
    }
    exit 0
}

Write-HookJson @{ permission = 'allow' }
exit 0
