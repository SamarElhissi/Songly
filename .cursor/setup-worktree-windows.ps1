$ErrorActionPreference = 'Stop'

function Get-SonglyPython {
    $candidates = @(
        @{ File = 'py'; Args = @('-3.12', '-c', 'import sys; print(sys.executable)') },
        @{ File = 'py'; Args = @('-3.11', '-c', 'import sys; print(sys.executable)') },
        @{ File = 'python'; Args = @('-c', 'import sys; print(sys.executable)') }
    )

    foreach ($candidate in $candidates) {
        $command = Get-Command $candidate.File -ErrorAction SilentlyContinue
        if (-not $command) {
            continue
        }
        try {
            $executable = & $candidate.File @($candidate.Args) 2>$null
            if (-not $executable) {
                continue
            }
            $version = & $executable -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
            if ($version -in @('3.11', '3.12')) {
                return $executable.Trim()
            }
        } catch {
            continue
        }
    }

    throw 'Songly worktree setup needs Python 3.11 or 3.12 on PATH.'
}

Write-Host 'Songly worktree setup: installing backend and frontend dependencies.'
Write-Host 'This script does not copy .env, databases, ACE-Step checkouts, or model weights.'

$python = Get-SonglyPython
Write-Host "Using Python: $python"

if (-not (Test-Path '.venv\Scripts\python.exe')) {
    & $python -m venv .venv
}

& .venv\Scripts\python.exe -m pip install --upgrade pip
# librosa 0.10.1 imports pkg_resources. setuptools 82+ no longer provides it.
& .venv\Scripts\python.exe -m pip install "setuptools<81"
& .venv\Scripts\python.exe -m pip install -r backend\requirements.txt

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'Songly worktree setup needs npm on PATH.'
}

Push-Location frontend
try {
    npm ci
} finally {
    Pop-Location
}

# Generate a local fake-generator .env from the committed example.
# Do not copy the root worktree .env, data/, ace-step/, or .venv-acestep/.
if (-not (Test-Path '.env') -and (Test-Path '.env.example')) {
    $envText = Get-Content '.env.example' -Raw
    $envText = $envText -replace 'SONGCRAFT_MUSIC_GENERATOR=acestep', 'SONGCRAFT_MUSIC_GENERATOR=fake'
    $envText = $envText -replace 'SONGCRAFT_LYRICS_GENERATOR=instruct', 'SONGCRAFT_LYRICS_GENERATOR=fake'
    $envText = $envText -replace 'SONGCRAFT_VOCAL_SYNTHESIZER=melody', 'SONGCRAFT_VOCAL_SYNTHESIZER=fake'
    $envText = $envText -replace 'SONGCRAFT_MIXER=pydub', 'SONGCRAFT_MIXER=fake'
    $envText = $envText -replace 'SONGCRAFT_BEAT_ANALYZER=librosa', 'SONGCRAFT_BEAT_ANALYZER=fake'
    $envText = $envText -replace 'SONGCRAFT_JOB_QUEUE=inprocess', 'SONGCRAFT_JOB_QUEUE=inline'
    Set-Content -Path '.env' -Value $envText -NoNewline
    Write-Host 'Wrote a fake-generator .env from .env.example.'
}

Write-Host 'Songly worktree setup complete.'
