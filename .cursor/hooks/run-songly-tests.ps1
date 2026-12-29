$ErrorActionPreference = 'Continue'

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
    if ($null -eq $payload -or $payload.Count -eq 0) {
        Write-Output '{}'
        return
    }
    $payload | ConvertTo-Json -Compress
}

function Get-ChangedFiles($hook) {
    $files = New-Object System.Collections.Generic.List[string]
    if ($hook -and $hook.modified_files) {
        foreach ($file in @($hook.modified_files)) {
            if ($file) { [void]$files.Add(([string]$file).Replace('\', '/')) }
        }
    }

    $gitFiles = @()
    try {
        $gitFiles += @(git diff --name-only HEAD 2>$null)
        $gitFiles += @(git ls-files --others --exclude-standard 2>$null)
    } catch {
        $gitFiles = @()
    }

    foreach ($file in $gitFiles) {
        if ($file) { [void]$files.Add(([string]$file).Replace('\', '/')) }
    }

    return $files | Select-Object -Unique
}

function Test-RelevantChange([string[]]$files, [string]$prefix) {
    foreach ($file in $files) {
        if ($file -like "$prefix*") {
            return $true
        }
    }
    return $false
}

function Get-Tail([string]$text, [int]$lines = 80) {
    if ([string]::IsNullOrWhiteSpace($text)) {
        return ''
    }
    $parts = $text -split "`r?`n"
    if ($parts.Count -le $lines) {
        return $text.Trim()
    }
    return (($parts | Select-Object -Last $lines) -join "`n").Trim()
}

$hook = Read-HookInput
$eventName = ''
if ($hook -and $hook.hook_event_name) {
    $eventName = [string]$hook.hook_event_name
}

$status = 'completed'
if ($hook -and $hook.status) {
    $status = [string]$hook.status
}

if ($status -ne 'completed') {
    Write-HookJson @{}
    exit 0
}

$subagentType = ''
if ($hook -and $hook.subagent_type) {
    $subagentType = [string]$hook.subagent_type
}

$skipFollowupAgents = @('architecture-qa', 'explore', 'browser', 'coordinator')
$changed = @(Get-ChangedFiles $hook)
$runBackend = Test-RelevantChange $changed 'backend/'
$runFrontend = Test-RelevantChange $changed 'frontend/'

if (-not $runBackend -and -not $runFrontend) {
    Write-HookJson @{}
    exit 0
}

$failures = New-Object System.Collections.Generic.List[string]

if ($runBackend) {
    $python = '.venv\Scripts\python.exe'
    if (-not (Test-Path $python)) {
        [void]$failures.Add('Backend tests could not run because .venv\Scripts\python.exe is missing. Run the Windows worktree setup script, then retry pytest.')
    } else {
        $backendOutput = & $python -m pytest 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) {
            [void]$failures.Add("Backend pytest failed.`n$backendOutput")
        }
    }
}

if ($runFrontend) {
    if (-not (Test-Path 'frontend\node_modules')) {
        [void]$failures.Add('Frontend tests could not run because frontend\node_modules is missing. Run the Windows worktree setup script, then retry npm test.')
    } else {
        Push-Location frontend
        try {
            $frontendOutput = & npm test 2>&1 | Out-String
            if ($LASTEXITCODE -ne 0) {
                [void]$failures.Add("Frontend npm test failed.`n$frontendOutput")
            }
        } finally {
            Pop-Location
        }
    }
}

if ($failures.Count -eq 0) {
    Write-HookJson @{}
    exit 0
}

if ($skipFollowupAgents -contains $subagentType) {
    Write-HookJson @{}
    exit 0
}

$summary = ($failures | ForEach-Object { Get-Tail $_ }) -join "`n`n"
$message = @"
Songly completion tests failed. Fix the failures, then finish again.

Changed files:
$($changed -join "`n")

Failure output:
$summary
"@

Write-HookJson @{ followup_message = $message.Trim() }
exit 0
