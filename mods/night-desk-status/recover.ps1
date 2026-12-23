# Loaded only for Herdr's Windows PowerShell. Never evaluate a saved command.
& {
    $address = $env:HC_TERMINAL_ID
    if ($address -notmatch '^t[0-9a-z]+$' -or !$env:HC_TERMINAL_SOCKET) { return }
    $stateRoot = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'data\night-desk-status\recovery'
    if (-not (Test-Path -LiteralPath (Join-Path $stateRoot "$address.json") -PathType Leaf)) { return }
    if (Test-Path -LiteralPath (Join-Path $stateRoot 'disabled')) { return }
    $tool = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $codex = Get-Command codex -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$tool -or !$codex) { return }
    $helper = Join-Path $PSScriptRoot 'sessions.py'
    $id = & $tool.Source -I $helper claim $address $PID (Get-Location).ProviderPath 2>$null
    if ($LASTEXITCODE -eq 0 -and $id -is [string] -and $id -match '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') {
        & $codex.Source --no-daemon resume $id
    }
}
