# ZIP operations on Windows PowerShell 5.1+ (also runs in memory on remote Windows).
param([string]$RequestJson)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$q=ConvertFrom-Json -InputObject $RequestJson
$root=[IO.Path]::GetFullPath([string]$q.root)
$limit=16GB
$stage=$null
$archive=$null
$stats=@{count=0;total=[long]0}
$names=@($q.names)
function Test-Segment([string]$part) {
    if(!$part -or $part -match '[<>:"/\\|?*\x00-\x1f]' -or $part -match '[. ]$' -or
        $part -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)'){throw "Unsafe ZIP name: $part"}
}
function Check-Item([string]$path) {
    if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) {throw 'Links and junctions are not supported'}
}
function Add-ZipEntry([string]$source,[string]$relative) {
    Check-Item $source
    Test-Segment ([IO.Path]::GetFileName($source))
    $stats.count++
    if ($stats.count -gt 50000) { throw 'ZIP entry limit: 50000' }
    if ([IO.Directory]::Exists($source)) {
        [void]$archive.CreateEntry($relative+'/')
        foreach($child in [IO.Directory]::EnumerateFileSystemEntries($source)){
            Add-ZipEntry $child ($relative+'/'+[IO.Path]::GetFileName($child))
        }
    } else {
        $stats.total+=([IO.FileInfo]::new($source)).Length
        if ($stats.total -gt $limit) {throw 'ZIP limit: 16 GiB'}
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$source,$relative,[IO.Compression.CompressionLevel]::Fastest)
    }
}
try {
    if (![IO.Directory]::Exists($root) -or !$names.Count) {throw 'Choose a folder and at least one item'}
    foreach ($name in $names){Test-Segment $name}
    $create=$q.op -eq 'create'
    if(!$create -and ($names.Count -ne 1 -or $names[0] -notmatch '\.zip$' -or $q.op -notin @('list','extract'))){throw 'Choose one ZIP archive'}
    if ($q.op -ne 'list') {
        $fresh=[IO.Path]::Combine($root,'.herdr-zip.'+[guid]::NewGuid().ToString('N'))
        if (Test-Path -LiteralPath $fresh) {throw 'Temporary ZIP path in use'}
        [void][IO.Directory]::CreateDirectory($fresh)
        Check-Item $fresh
        $stage=$fresh
    }
    if ($create) {
        $stem=[string]$q.name -replace '(?i)\.zip$',''
        Test-Segment $stem
        $payload=[IO.Path]::Combine($stage,'archive.zip')
        $archive=[IO.Compression.ZipFile]::Open($payload,[IO.Compression.ZipArchiveMode]::Create,[Text.Encoding]::UTF8)
        foreach ($name in $names){Add-ZipEntry ([IO.Path]::Combine($root,$name)) $name}
    } else {
        $file=[IO.Path]::Combine($root,$names[0])
        Check-Item $file
        $stem=$names[0].Substring(0,$names[0].Length-4).TrimEnd(' ','.')
        if (!$stem){$stem='Archive'}
        Test-Segment $stem
        $archive=[IO.Compression.ZipFile]::OpenRead($file)
        $stats.count=$archive.Entries.Count
        if($stats.count -gt 50000){throw 'ZIP entry limit: 50000'}
        $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $sample=[Collections.Generic.List[object]]::new()
        foreach($entry in $archive.Entries){
            $path=$entry.FullName.Replace('\','/')
            $dir=$path.EndsWith('/')
            $part=$path.TrimEnd('/')
            if(!$part -or $path.Contains('//')){throw 'Invalid ZIP path'}
            foreach($segment in $part.Split('/')){Test-Segment $segment}
            if(!$seen.Add($part.Normalize())){throw 'Duplicate ZIP path'}
            $type=($entry.ExternalAttributes -shr 16) -band 61440
            if($type -notin @(0,16384,32768) -or ($entry.ExternalAttributes -band 1024)){throw 'Links and special files are not supported'}
            if ($dir -and $entry.Length){throw 'Invalid ZIP folder'}
            $stats.total+=$entry.Length
            if ($stats.total -gt $limit){throw 'ZIP limit: 16 GiB'}
            if($sample.Count -lt 200){$sample.Add(@{name=$part;dir=$dir;size=$entry.Length})}
        }
        if($q.op -eq 'list'){
            ConvertTo-Json -Compress -Depth 5 -InputObject @{items=$sample.ToArray();count=$stats.count;bytes=$stats.total}
            return
        }
        $payload=$stage
        $prefix=$stage+'\'
        $buffer=New-Object byte[] 131072
        foreach($entry in $archive.Entries){
            $path=$entry.FullName.Replace('/','\')
            $dest=[IO.Path]::GetFullPath([IO.Path]::Combine($stage,$path))
            if(!$dest.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid ZIP destination'}
            if($path.EndsWith('\')){[void][IO.Directory]::CreateDirectory($dest);continue}
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
            $source=$entry.Open()
            try {
                $out=[IO.File]::Open($dest,[IO.FileMode]::CreateNew)
                try {
                    $left=$entry.Length
                    while(($read=$source.Read($buffer,0,$buffer.Length)) -gt 0){
                        $left-=$read
                        if($left -lt 0){throw 'Invalid ZIP file length'}
                        $out.Write($buffer,0,$read)
                    }
                    if($left){throw 'Incomplete ZIP entry'}
                } finally {$out.Dispose()}
            } finally {$source.Dispose()}
            if ($entry.LastWriteTime.Year -ge 1980) {[IO.File]::SetLastWriteTimeUtc($dest,$entry.LastWriteTime.UtcDateTime)}
        }
    }
    $archive.Dispose();$archive=$null
    $ext=if($create){'.zip'}else{''}
    $published=$false
    for($i=0;$i -lt 10000;$i++){
        $leaf=if($i){"$stem ($i)$ext"}else{"$stem$ext"}
        $target=[IO.Path]::Combine($root,$leaf)
        try {
            if($create){[IO.File]::Move($payload,$target)}else{[IO.Directory]::Move($payload,$target);$stage=$null}
            $published=$true;break
        } catch [IO.IOException] { if(!(Test-Path -LiteralPath $target)){throw} }
    }
    if(!$published){throw 'No free ZIP destination'}
    ConvertTo-Json -Compress -InputObject @{name=$leaf;count=$stats.count;bytes=$stats.total}
} finally {
    if($archive){$archive.Dispose()}
    if($stage -and [IO.Directory]::Exists($stage) -and [IO.Path]::GetFileName($stage) -match '^\.herdr-zip\.[a-f0-9]{32}$' -and [IO.Path]::GetDirectoryName($stage).TrimEnd('\') -eq $root.TrimEnd('\')){
        Check-Item $stage
        [IO.Directory]::Delete($stage,$true)
    }
}
