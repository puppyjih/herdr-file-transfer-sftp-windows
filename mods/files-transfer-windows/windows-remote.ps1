# Windows port additions, 2026-11-17. Apache-2.0; see LICENSE and NOTICE.
# Sent in memory to remote Windows hosts; no server-side installation.
param([string]$RequestJson)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$q=$RequestJson | ConvertFrom-Json
function Json($value){ConvertTo-Json -InputObject $value -Depth 8 -Compress}
function Full([string]$p){
  if(!$p -or $p -match '[\x00-\x1f]'){throw 'Invalid path'}
  [IO.Path]::GetFullPath($p)
}
function Name([string]$n){
  if(!$n -or $n -in @('.','..') -or $n -match '[<>:"/\\|?*\x00-\x1f]' -or $n -match '[. ]$' -or $n -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)'){throw 'Invalid Windows file name'}
}
function NoLink([string]$p){
  if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Links/junctions are not supported'}
}
function Publish([string]$src,[string]$dir,[string]$n){
  Name $n
  $isDir=[IO.Directory]::Exists($src)
  # Replacement is an explicit, file-only choice. Recheck the snapshot at publish time.
  if($q.policy -eq 'replace'){
    $to=[IO.Path]::Combine($dir,$n)
    if($isDir -or (Full $src) -eq (Full $to) -or ![IO.File]::Exists($to)){throw 'Destination changed. Retry to confirm.'}
    NoLink $to
    $before=Get-Item -LiteralPath $to -Force
    $stamp="$($before.Length):$($before.LastWriteTimeUtc.Ticks):$($before.CreationTimeUtc.Ticks)"
    if(!$q.expected -or $stamp -cne $q.expected){throw 'Destination changed. Retry to confirm.'}
    if($before.IsReadOnly){throw 'ND_REPLACE_19'}
    try{[IO.File]::Replace($src,$to,[System.Management.Automation.Language.NullString]::Value)}
    catch{
      $err=$_.Exception.GetBaseException()
      $code=$err.HResult -band 65535
      # SCP may create an Administrators-owned file without WRITE_DAC for
      # the desktop user. Restage only uploaded files, never a move source.
      if($code -ne 5 -or $q.action -ne 'stage-place'){throw "ND_REPLACE_$code $($err.Message)"}
      $copy=Join-Path ([IO.Path]::GetDirectoryName($src)) ('.nd-'+[guid]::NewGuid().ToString('N'))
      try{
        [IO.File]::Copy($src,$copy,$false)
        $now=Get-Item -LiteralPath $to -Force
        if($now.Attributes -band [IO.FileAttributes]::ReparsePoint -or
            "$($now.Length):$($now.LastWriteTimeUtc.Ticks):$($now.CreationTimeUtc.Ticks)" -cne $q.expected){
          throw 'Destination changed. Retry to confirm.'
        }
        try{[IO.File]::Replace($copy,$to,[System.Management.Automation.Language.NullString]::Value)}
        catch{
          $err=$_.Exception.GetBaseException()
          throw "ND_REPLACE_$($err.HResult -band 65535) $($err.Message)"
        }
      }finally{if([IO.File]::Exists($copy)){[IO.File]::Delete($copy)}}
    }
    return $n
  }
  $ext=if($isDir -or $n.StartsWith('.')){''}else{[IO.Path]::GetExtension($n)}
  $stem=$n.Substring(0,$n.Length-$ext.Length)
  for($i=0;$i -lt 10000;$i++){
    $dest=Join-Path $dir $(if($i -eq 0){$n}else{"$stem ($i)$ext"})
    try{
      if($isDir){[IO.Directory]::Move($src,$dest)}else{[IO.File]::Move($src,$dest)}
      return [IO.Path]::GetFileName($dest)
    }catch [IO.IOException]{if(!(Test-Path -LiteralPath $dest)){throw}}
  }
  throw 'Too many names already exist'
}
function CopyNode([string]$src,[string]$dest){
  NoLink $src
  if([IO.Directory]::Exists($src)){
    [IO.Directory]::CreateDirectory($dest) | Out-Null
    foreach($child in Get-ChildItem -LiteralPath $src -Force){
      CopyNode $child.FullName (Join-Path $dest $child.Name)
    }
  }else{[IO.File]::Copy($src,$dest,$false)}
}
function TransferEntry([string]$path,[string]$destination,[bool]$move){
  $src=Full $path
  $dir=Full $destination
  $parent=[IO.Path]::GetDirectoryName($src)
  if(!$parent -or $src -eq $env:USERPROFILE){throw 'Cannot transfer a drive root or home folder'}
  if(![IO.Directory]::Exists($dir)){throw 'Destination folder does not exist'}
  foreach($start in @($parent,$dir)){
    for($folder=$start;$folder;$folder=[IO.Path]::GetDirectoryName($folder)){NoLink $folder}
  }
  NoLink $src
  $isDir=[IO.Directory]::Exists($src)
  if($isDir -and ($dir.TrimEnd('\')+'\').StartsWith($src.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){
    throw 'Choose a destination outside the source folder'
  }
  $n=[IO.Path]::GetFileName($src)
  Name $n
  if($move){
    if($parent.TrimEnd('\') -eq $dir.TrimEnd('\')){return $false}
    if($q.policy -in @('keep','replace','avoid')){return (Publish $src $dir $n)}
    $dest=Join-Path $dir $n
    if(Test-Path -LiteralPath $dest){throw 'An item with that name already exists'}
    if($isDir){[IO.Directory]::Move($src,$dest)}else{[IO.File]::Move($src,$dest)}
    return $true
  }
  $stage=Join-Path $dir ('.herdr-upload.'+[Guid]::NewGuid().ToString('N'))
  [IO.Directory]::CreateDirectory($stage) | Out-Null
  try {
    $item=Join-Path $stage $n
    CopyNode $src $item
    Publish $item $dir $n
  } finally {
    if((Full ([IO.Path]::GetDirectoryName($stage))).TrimEnd('\') -ne $dir.TrimEnd('\') -or
       [IO.Path]::GetFileName($stage) -notmatch '^\.herdr-upload\.[a-f0-9]{32}$'){throw 'Invalid staging path'}
    NoLink $stage
    Remove-Item -LiteralPath $stage -Recurse -Force
  }
}
try{
  switch($q.action){
    'drives' {
      $volumes=@([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in @('Fixed','Removable','Network') } | ForEach-Object { $_.Name -replace '\\','/' })
      Json $volumes;break
    }
    'list'{
      Json @(Get-ChildItem -LiteralPath (Full $q.path) -Force | Where-Object {$_.Name -ne '.git' -and $_.Name -notmatch '^\.herdr-(upload|download|zip)\.'} | Select-Object -First 5001 | ForEach-Object {@{name=$_.Name;dir=$_.PSIsContainer;hidden=[bool]($_.Attributes -band [IO.FileAttributes]::Hidden);mtime=([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeMilliseconds();size=$_.Length}})
      break
    }
    'size'{Json (Get-Item -LiteralPath (Full $q.path)).Length;break}
    'tree-bytes'{
      $path=Full $q.path
      if(!(Test-Path -LiteralPath $path)){Json 0;break}
      $sizes=@(Get-ChildItem -LiteralPath $path -File -Recurse -Force -ErrorAction SilentlyContinue | Select-Object -First 5001 -ExpandProperty Length)
      if($sizes.Count -gt 5000){Json $null}else{Json ([long]($sizes | Measure-Object -Sum).Sum)}
      break
    }
    'new-file'{$p=Full $q.path;Name ([IO.Path]::GetFileName($p));[IO.File]::Open($p,[IO.FileMode]::CreateNew).Dispose();Json $true;break}
    'new-folder'{$p=Full $q.path;Name ([IO.Path]::GetFileName($p));if(Test-Path -LiteralPath $p){throw 'Name already exists'};New-Item -ItemType Directory -Path $p | Out-Null;Json $true;break}
    'rename'{$p=Full $q.path;$to=Full $q.to;Name ([IO.Path]::GetFileName($to));if([IO.Directory]::Exists($p)){[IO.Directory]::Move($p,$to)}else{[IO.File]::Move($p,$to)};Json $true;break}
    'move-entry'{Json (TransferEntry $q.path $q.destination $true);break}
    'copy-entry'{Json (TransferEntry $q.path $q.destination $false);break}
    'stage-create'{
      $dir=Full $q.path
      if(![IO.Directory]::Exists($dir)){throw 'Upload folder does not exist'}
      $stage=Join-Path $dir ('.herdr-upload.'+[Guid]::NewGuid().ToString('N'))
      [IO.Directory]::CreateDirectory($stage) | Out-Null
      Json ($stage -replace '\\','/');break
    }
    {$_ -in 'stage-place','stage-remove'}{
      $dir=(Full $q.destination).TrimEnd('\');$stage=Full $q.path
      if([IO.Path]::GetDirectoryName($stage).TrimEnd('\') -ne $dir -or [IO.Path]::GetFileName($stage) -notmatch '^\.herdr-upload\.[a-f0-9]{32}$'){throw 'Invalid staging path'}
      NoLink $stage
      $names=@()
      if($q.action -eq 'stage-place'){
        foreach($item in Get-ChildItem -LiteralPath $stage -Force){NoLink $item.FullName;$names+=Publish $item.FullName $dir $item.Name}
      }
      Remove-Item -LiteralPath $stage -Recurse -Force
      Json @($names);break
    }
    'remove'{
      $p=Full $q.path
      if($p -eq (Full $q.root) -or $p -eq [IO.Path]::GetPathRoot($p) -or $p -eq $env:USERPROFILE){throw 'Refusing to remove root/home/current folder'}
      NoLink $p
      Remove-Item -LiteralPath $p -Recurse -Force
      Json $true;break
    }
    default{throw 'Unsupported remote Windows operation'}
  }
}catch{[Console]::Error.WriteLine($_.Exception.Message);exit 1}
