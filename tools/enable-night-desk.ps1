[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$AppHome,
    [string]$ShellProfile = $PROFILE.CurrentUserCurrentHost
)

$ErrorActionPreference = 'Stop'
$AppHome = (Resolve-Path -LiteralPath $AppHome).Path
$recovery = Join-Path $AppHome 'mods\night-desk-status\recover.ps1'
if (!(Test-Path -LiteralPath $recovery -PathType Leaf)) { throw 'Install Night Desk before enabling its startup integration.' }
$keys = Join-Path $AppHome 'keys.json'
$backup = Join-Path $AppHome ('data\night-desk-installer\keys-' + [Guid]::NewGuid().ToString('N'))
$encoding = [Text.UTF8Encoding]::new($false)
function Save-DeskSetting([string]$File,[string]$Text) {
    $parent = [IO.Path]::GetDirectoryName($File)
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $staged = Join-Path $parent ('.night-desk-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($staged,$Text,$encoding)
        if ([IO.File]::Exists($File)) {
            [IO.Directory]::CreateDirectory($backup) | Out-Null
            [IO.File]::Replace($staged,$File,(Join-Path $backup ([IO.Path]::GetFileName($File))))
        } else { [IO.File]::Move($staged,$File) }
    } finally {
        if (Test-Path -LiteralPath $staged -PathType Leaf) { Remove-Item -LiteralPath $staged }
    }
}

if (Test-Path -LiteralPath $keys -PathType Leaf) {
    $settings = [IO.File]::ReadAllText($keys) | ConvertFrom-Json
    $shortcuts = [ordered]@{'ctrl-shift-g'='night-desk-status.search';'ctrl-shift-r'='night-desk-status.recover';'ctrl-shift-m'='night-desk-status.machines'}
    $section = 'layout:night-desk'
    if (!$settings.$section) { $settings | Add-Member -NotePropertyName $section -NotePropertyValue ([pscustomobject]@{}) }
    $changed = $false
    foreach ($key in $shortcuts.Keys) {
        if ($settings.$section.$key -or $settings.global.$key -or $settings.terminal.$key) { continue }
        $settings.$section | Add-Member -NotePropertyName $key -NotePropertyValue $shortcuts[$key]
        $changed = $true
    }
    if ($changed) { Save-DeskSetting $keys (($settings | ConvertTo-Json -Depth 32) + [Environment]::NewLine) }
}

# Only restored Herdr PowerShell processes with a matching record can resume Codex.
$marker = '# Night Desk - Herdr session recovery'
$profileText = if ([IO.File]::Exists($ShellProfile)) { [IO.File]::ReadAllText($ShellProfile) } else { '' }
if (!$profileText.Contains($marker)) {
    $scriptPath = $recovery.Replace("'","''")
    $block = @'
# Night Desk - Herdr session recovery
if ($env:HC_TERMINAL_ID -and $env:HC_TERMINAL_SOCKET -and (Test-Path -LiteralPath '__ND_HELPER__' -PathType Leaf)) {
    & '__ND_HELPER__'
}
# End Night Desk
'@
    $block = $block.Replace('__ND_HELPER__',$scriptPath)
    $prefix = if ($profileText -and !$profileText.EndsWith([Environment]::NewLine)) { [Environment]::NewLine } else { '' }
    $encoding = [Text.UTF8Encoding]::new($true)
    Save-DeskSetting $ShellProfile ($profileText + $prefix + $block + [Environment]::NewLine)
} elseif (!$profileText.Contains($recovery.Replace("'","''"))) {
    throw 'The Night Desk startup entry points to another Herdr profile.'
}
$enabled = Join-Path $AppHome 'data\night-desk-status\recovery\enabled'
if (![IO.File]::Exists($enabled)) { Save-DeskSetting $enabled 'PowerShell' }
if ([IO.Directory]::Exists($backup)) { Write-Output "Original keyboard bindings and profile saved in $backup" }
