[CmdletBinding()]
param(
    [string]$AppHome = $env:HERDR_APP_HOME,
    [switch]$EnableRecovery,
    [switch]$UpdateFiles,
    [switch]$NoActivate
)

$ErrorActionPreference = 'Stop'
if (-not $AppHome) {
    $AppHome = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config\herdr-app'
}
if (-not (Test-Path -LiteralPath (Join-Path $AppHome 'layouts\main.json') -PathType Leaf)) {
    throw 'Start Herdr Desktop once, then run this installer again.'
}
$AppHome = (Resolve-Path -LiteralPath $AppHome).Path
$package = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$mover = Join-Path $AppHome 'mods'
$modules = @('night-desk-activity', 'night-desk-brand', 'night-desk-pane', 'night-desk-spaces',
             'night-desk-status', 'night-desk-switcher', 'night-desk-tabs', 'night-desk-projects')
$filesMod = 'files-transfer-windows'

foreach ($item in @('mods\night-desk-activity\office.js', 'mods\night-desk-activity\board.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $package $item) -PathType Leaf)) {
        throw "The downloaded package is missing $item"
    }
}
foreach ($name in $modules + $filesMod) {
    foreach ($file in @('mod.json', 'main.js')) {
        if (-not (Test-Path -LiteralPath (Join-Path $package "mods\$name\$file") -PathType Leaf)) {
            throw "The downloaded package is incomplete: $name/$file"
        }
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $package 'mods\night-desk-projects\model.js') -PathType Leaf)) {
    throw 'The downloaded package is missing the Night Desk project model.'
}

# The folder and SSH profiles belong to this installation, not the package.
function Get-ProjectLayout([string]$Installed, [string]$Template) {
    if (-not (Test-Path -LiteralPath $Installed -PathType Leaf)) { return }
    $previous = Get-Content -LiteralPath $Installed -Raw -Encoding UTF8 | ConvertFrom-Json
    $oldTabs = $previous.children.children | Where-Object { $_.id -eq 'tabs' }
    $customMenu = $previous.terminal_menu -eq 'night-desk-menu' -and
        (Test-Path -LiteralPath (Join-Path $mover 'night-desk-menu\main.js')) -and
        (Test-Path -LiteralPath (Join-Path $mover 'night-desk-new-menu\main.js'))
    if (-not $oldTabs.content.props -and -not $customMenu) { return }
    $next = Get-Content -LiteralPath $Template -Raw -Encoding UTF8 | ConvertFrom-Json
    $tabs = $next.children.children | Where-Object { $_.id -eq 'tabs' }
    if ($oldTabs.content.props) {
        $tabs.content | Add-Member -NotePropertyName props -NotePropertyValue $oldTabs.content.props -Force
    }
    if ($customMenu) {
        $next | Add-Member -NotePropertyName terminal_menu -NotePropertyValue 'night-desk-menu' -Force
    }
    return ($next | ConvertTo-Json -Depth 60)
}

$layoutOverride = Get-ProjectLayout (Join-Path $AppHome 'layouts\night-desk.json') (Join-Path $package 'layouts\night-desk.json')
$backup = Join-Path $AppHome ('data\night-desk-installer\backup-' + [Guid]::NewGuid().ToString('N'))
function Copy-PackageFile([string]$Relative) {
    $source = Join-Path $package $Relative
    $destination = Join-Path $AppHome $Relative
    $keepProfiles = ($Relative -eq 'layouts\night-desk.json' -and $layoutOverride)
    if (Test-Path -LiteralPath $destination -PathType Leaf) {
        if ($keepProfiles) {
            if ([IO.File]::ReadAllText($destination) -ceq $layoutOverride) { return }
        } elseif ((Get-FileHash -LiteralPath $source).Hash -eq (Get-FileHash -LiteralPath $destination).Hash) { return }
        $saved = Join-Path $backup $Relative
        [IO.Directory]::CreateDirectory((Split-Path -Parent $saved)) | Out-Null
        Copy-Item -LiteralPath $destination -Destination $saved
    }
    [IO.Directory]::CreateDirectory((Split-Path -Parent $destination)) | Out-Null
    if ($keepProfiles) {
        [IO.File]::WriteAllText($destination, $layoutOverride, [Text.UTF8Encoding]::new($false))
    } else {
        Copy-Item -LiteralPath $source -Destination $destination -Force
    }
}

$filesTarget = Join-Path $mover $filesMod
[IO.Directory]::CreateDirectory($mover) | Out-Null
if (Test-Path -LiteralPath $filesTarget) {
    foreach ($file in @('mod.json', 'main.js')) {
        if (-not (Test-Path -LiteralPath (Join-Path $filesTarget $file) -PathType Leaf)) {
            throw "The existing Files module is incomplete: $filesTarget"
        }
    }
    if ($UpdateFiles) {
        Get-ChildItem -LiteralPath (Join-Path $package "mods\$filesMod\ui") -Filter '*.svg' -File | ForEach-Object {
            Copy-PackageFile "mods\$filesMod\ui\$($_.Name)"
        }
        foreach ($name in @('browser.js','windows.js','windows.ps1','windows-remote.ps1','ssh.js','archive.ps1','archive.py','archive.js','explorer.js','transfers.js','main.js')) {
            Copy-PackageFile "mods\$filesMod\$name"
        }
    }
} else {
    # Publish the bundled Files module only after its full icon tree is copied.
    $staging = Join-Path $AppHome ('data\night-desk-installer\stage-' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($staging) | Out-Null
    Copy-Item -LiteralPath (Join-Path $package "mods\$filesMod") -Destination $staging -Recurse
    $ready = (Resolve-Path -LiteralPath (Join-Path $staging $filesMod)).Path
    $modsRoot = (Resolve-Path -LiteralPath $mover).Path
    $prefix = $AppHome.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not $ready.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        -not $modsRoot.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The module paths are outside the Herdr settings directory.'
    }
    $filesTarget = Join-Path $modsRoot $filesMod
    if (Test-Path -LiteralPath $filesTarget) { throw "The Files module was installed concurrently: $filesTarget" }
    Move-Item -LiteralPath $ready -Destination $filesTarget
}

foreach ($name in $modules) {
    $source = Join-Path $package "mods\$name"
    Get-ChildItem -LiteralPath $source -Recurse -File | Where-Object {
        $_.Name -notin @('gpui-kit.d.ts', 'jsconfig.json') -and $_.Extension -ne '.pyc'
    } | ForEach-Object { Copy-PackageFile ($_.FullName.Substring($package.Length + 1)) }
}
Copy-PackageFile 'themes\night-desk.json'
Copy-PackageFile 'layouts\night-desk.json'
if ($EnableRecovery) {
    & (Join-Path $package 'tools\enable-night-desk.ps1') -AppHome $AppHome
}

Write-Output "Night Desk installed in $AppHome"
if (Test-Path -LiteralPath $backup) { Write-Output "Replaced files backed up to $backup" }
if (-not $NoActivate) {
    $exe = Join-Path $env:LOCALAPPDATA 'Programs\herdr-app\herdr-app.exe'
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
        $found = Get-Command herdr-app -CommandType Application -ErrorAction SilentlyContinue
        if ($found) { $exe = $found.Source }
    }
    if (Test-Path -LiteralPath $exe -PathType Leaf) {
        $previousAppHome = $env:HERDR_APP_HOME
        try {
            $env:HERDR_APP_HOME = $AppHome
            try {
                # Pipe the GUI executable's output so Windows PowerShell waits for it.
                & $exe do layout.switch --name night-desk | Out-Null
                $status = & $exe status | Out-String | ConvertFrom-Json
                if ($status.layout -eq 'night-desk') {
                    Write-Output 'Night Desk is active.'
                    return
                }
            } catch {
                Write-Verbose $_.Exception.Message
            }
        } finally { $env:HERDR_APP_HOME = $previousAppHome }
    }
    Write-Output 'Open Herdr Desktop and choose night-desk under Settings > Look.'
}
