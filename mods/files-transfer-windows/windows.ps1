# Windows port and transfer queue additions. Apache-2.0; see LICENSE and NOTICE.
param([Parameter(Mandatory=$true)][string]$RequestJson)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$utf8=[Text.UTF8Encoding]::new($false)
$q=$RequestJson | ConvertFrom-Json
function Json($value) { ConvertTo-Json -InputObject $value -Depth 12 -Compress }
function Full([string]$p) {
  if([string]::IsNullOrWhiteSpace($p) -or $p -match '[\x00-\x1f]'){throw 'Invalid path'}
  [IO.Path]::GetFullPath($p)
}
function Name([string]$n) {
  if(!$n -or $n -in @('.','..') -or $n -match '[<>:"/\\|?*\x00-\x1f]' -or $n -match '[. ]$' -or $n -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)'){throw 'Invalid Windows file name'}
  $n
}
function Within([string]$p,[string]$root) {
  $p=Full $p; $root=(Full $root).TrimEnd('\')+'\'
  if(!$p.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)){throw 'Path is outside its temporary directory'}
  $p
}
function NoLink([string]$p) {
  if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Copying links/junctions is not supported'}
}
function CheckCancel([string]$status) {
  if([IO.File]::Exists($status+'.cancel')){throw [OperationCanceledException]::new('Transfer cancelled')}
}
function Clone([string]$src,[string]$dst,[string]$status) {
  CheckCancel $status
  NoLink $src
  if([IO.Directory]::Exists($src)) {
    [IO.Directory]::CreateDirectory($dst) | Out-Null
    foreach($child in Get-ChildItem -LiteralPath $src -Force){ Clone $child.FullName (Join-Path $dst $child.Name) $status }
    return
  }
  $inputStream=[IO.File]::OpenRead($src)
  try {
    $outputStream=[IO.File]::Open($dst,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    try {
      $buffer=New-Object byte[] 1048576
      while(($count=$inputStream.Read($buffer,0,$buffer.Length)) -gt 0){
        CheckCancel $status
        $outputStream.Write($buffer,0,$count)
      }
    } finally {$outputStream.Dispose()}
  } finally {$inputStream.Dispose()}
  [IO.File]::SetLastWriteTimeUtc($dst,[IO.File]::GetLastWriteTimeUtc($src))
}
function TreeBytes([string]$path,[string]$status) {
  if(!(Test-Path -LiteralPath $path)){return [long]0}
  $sum=[long]0
  $visited=0
  $pending=[Collections.Generic.Stack[IO.FileSystemInfo]]::new()
  $pending.Push((Get-Item -LiteralPath $path -Force))
  while($pending.Count -gt 0){
    if($status){CheckCancel $status}
    if(++$visited -gt 5000){return $null}
    $item=$pending.Pop()
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){return $null}
    if($item -is [IO.DirectoryInfo]){
      foreach($child in $item.EnumerateFileSystemInfos()){
        if(($pending.Count+$visited) -ge 5000){return $null}
        $pending.Push($child)
      }
    }else{$sum+=$item.Length}
  }
  $sum
}
function RejectNestedCopy([string]$src,[string]$dir){
  if([IO.Directory]::Exists($src) -and ((Full $dir).TrimEnd('\')+'\').StartsWith((Full $src).TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){
    throw 'Choose a destination outside the source folder'
  }
}
function MoveEntry([string]$path,[string]$destination) {
  $src=Full $path
  $dir=Full $destination
  $parent=[IO.Path]::GetDirectoryName($src)
  if(!$parent -or $src -eq $env:USERPROFILE){throw 'Cannot move a drive root or home folder'}
  if(![IO.Directory]::Exists($dir)){throw 'Destination folder does not exist'}
  foreach($start in @($parent,$dir)){
    for($folder=$start;$folder;$folder=[IO.Path]::GetDirectoryName($folder)){NoLink $folder}
  }
  NoLink $src
  RejectNestedCopy $src $dir
  if($parent.TrimEnd('\') -eq $dir.TrimEnd('\')){return $false}
  $to=Join-Path $dir (Name ([IO.Path]::GetFileName($src)))
  if($q.policy -in @('keep','replace','avoid')){return (Publish $src $dir ([IO.Path]::GetFileName($src)))}
  if(Test-Path -LiteralPath $to){throw 'An item with that name already exists'}
  if([IO.Directory]::Exists($src)){[IO.Directory]::Move($src,$to)}else{[IO.File]::Move($src,$to)}
  $true
}
function Publish([string]$src,[string]$dir,[string]$n) {
  $n=Name $n; $isDir=[IO.Directory]::Exists($src)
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
      throw "ND_REPLACE_$code $($err.Message)"
    }
    return $to
  }
  $ext=if($isDir -or $n.StartsWith('.')){''}else{[IO.Path]::GetExtension($n)}
  $stem=$n.Substring(0,$n.Length-$ext.Length)
  for($i=0;$i -lt 10000;$i++) {
    $candidate=Join-Path $dir $(if($i -eq 0){$n}else{"$stem ($i)$ext"})
    try {
      if($isDir){[IO.Directory]::Move($src,$candidate)}else{[IO.File]::Move($src,$candidate)}
      return $candidate
    } catch [IO.IOException] { if(!(Test-Path -LiteralPath $candidate)){throw} }
  }
  throw 'Too many names already exist'
}
function JobPath([string]$p) {
  $root=Join-Path $q.appHome 'data\files-transfer-windows'
  $p=Within $p $root
  if([IO.Path]::GetFileName($p) -notmatch '^win-[a-zA-Z0-9-]+$'){throw 'Invalid transfer ID'}
  $p
}
function RemoveStage([string]$p,[string]$dir) {
  $p=Within $p $dir
  if([IO.Path]::GetDirectoryName($p).TrimEnd('\') -ne (Full $dir).TrimEnd('\') -or
     [IO.Path]::GetFileName($p) -notmatch '^\.herdr-(upload|download)\.[a-f0-9]{32}$'){throw 'Invalid staging path'}
  if(Test-Path -LiteralPath $p){NoLink $p;Remove-Item -LiteralPath $p -Recurse -Force}
}
function QuoteArgument([string]$arg) {
  # Windows native argv quoting. Double backslashes before a quote and before the closing quote.
  '"'+(($arg -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1')+'"'
}
function Scp([string[]]$items,[string]$status) {
  $exe=(Get-Command scp.exe -ErrorAction Stop).Source
  if($status){
    CheckCancel $status
    $psi=[Diagnostics.ProcessStartInfo]::new()
    $psi.FileName=$exe
    $psi.Arguments=($items | ForEach-Object {QuoteArgument $_}) -join ' '
    $psi.UseShellExecute=$false
    $psi.CreateNoWindow=$true
    $psi.RedirectStandardError=$true
    $process=[Diagnostics.Process]::Start($psi)
    try{
      $errors=$process.StandardError.ReadToEndAsync()
      while(!$process.WaitForExit(150)){
        if([IO.File]::Exists($status+'.cancel')){
          try{$process.Kill()}catch [InvalidOperationException]{if(!$process.HasExited){throw}}
          $process.WaitForExit()
          CheckCancel $status
        }
      }
      CheckCancel $status
      if($process.ExitCode -ne 0){throw "SCP exit $($process.ExitCode): $($errors.GetAwaiter().GetResult())"}
    }finally{$process.Dispose()}
    return
  }
  # Native stderr is diagnostic output, not a PowerShell terminating error.
  $old=$ErrorActionPreference; $ErrorActionPreference='Continue'
  try { $result=& $exe @items 2>&1; $code=$LASTEXITCODE }
  finally { $ErrorActionPreference=$old }
  if($code -ne 0){throw "SCP exit ${code}: $($result -join [Environment]::NewLine)"}
}
function Set-ReceivedTime([string]$path,[DateTime]$now,[string]$status) {
  NoLink $path
  if([IO.Directory]::Exists($path)){
    foreach($child in [IO.Directory]::EnumerateFileSystemEntries($path)){
      CheckCancel $status
      Set-ReceivedTime $child $now $status
    }
    [IO.Directory]::SetLastWriteTimeUtc($path,$now)
  } else {
    [IO.File]::SetLastWriteTimeUtc($path,$now)
  }
}
function Worker {
  $status=JobPath $q.status; $stage=$null; $dir=$null; $dest=@()
  try {
    CheckCancel $status
    if($q.kind -eq 'download') {
      $dir=Full $q.destination; [IO.Directory]::CreateDirectory($dir) | Out-Null
      if(!$q.remote){RejectNestedCopy (Full $q.source) $dir}
      $stage=Join-Path $dir ('.herdr-download.'+[Guid]::NewGuid().ToString('N'))
      [IO.Directory]::CreateDirectory($stage) | Out-Null
      $n=Name $q.name; $staged=Join-Path $stage $n
      $total=if($q.remote){$q.total}else{TreeBytes (Full $q.source) $status}
      [IO.File]::WriteAllText($status+'.progress',(Json @{path=$staged;total=$total}),$utf8)
      if($q.remote){Scp @('-r','-p','-B','-o','BatchMode=yes','-o','ConnectTimeout=15','--',[string]$q.source,($staged -replace '\\','/')) $status}
      else {Clone (Full $q.source) $staged $status}
      CheckCancel $status
      Set-ReceivedTime $staged ([DateTime]::UtcNow) $status
      CheckCancel $status
      $dest=@(Publish $staged $dir $n)
    } elseif($q.kind -eq 'upload-local') {
      $dir=Full $q.destination
      if(![IO.Directory]::Exists($dir)){throw 'Destination folder does not exist'}
      foreach($source in $q.sources){RejectNestedCopy (Full $source) $dir}
      $stage=Join-Path $dir ('.herdr-upload.'+[Guid]::NewGuid().ToString('N'))
      [IO.Directory]::CreateDirectory($stage) | Out-Null
      $total=[long]0
      foreach($source in $q.sources){
        $size=TreeBytes (Full $source) $status
        if($null -eq $size){$total=$null;break}
        $total+=$size
      }
      [IO.File]::WriteAllText($status+'.progress',(Json @{path=$stage;total=$total}),$utf8)
      $stagedItems=@()
      foreach($source in $q.sources) {
        $src=Full $source; $n=Name ([IO.Path]::GetFileName($src.TrimEnd('\')))
        $unit=Join-Path $stage ([Guid]::NewGuid().ToString('N'))
        [IO.Directory]::CreateDirectory($unit) | Out-Null
        $item=Join-Path $unit $n
        Clone $src $item $status
        $stagedItems+=@{path=$item;name=$n}
      }
      CheckCancel $status
      foreach($item in $stagedItems){$dest+=Publish $item.path $dir $item.name}
    } elseif($q.kind -eq 'upload-remote') {
      $scpArgs=@('-r','-p','-B','-o','BatchMode=yes','-o','ConnectTimeout=15','--')
      $total=[long]0
      foreach($source in $q.sources){
        $src=Full $source;NoLink $src
        if($null -ne $total){
          $size=TreeBytes $src $status
          if($null -eq $size){$total=$null}else{$total+=$size}
        }
        $scpArgs+=($src -replace '\\','/')
      }
      [IO.File]::WriteAllText($status+'.progress',(Json @{total=$total}),$utf8)
      $scpArgs+=[string]$q.destination
      Scp $scpArgs $status
    } else {throw 'Unknown transfer kind'}
    [IO.File]::WriteAllText($status+'.dest',(Json @($dest)),$utf8)
    [IO.File]::WriteAllText($status+'.tmp','0',$utf8)
  } catch [OperationCanceledException] {
    [IO.File]::WriteAllText($status+'.tmp','2',$utf8)
  } catch {
    [IO.File]::WriteAllText($status+'.log',($_.Exception.Message),$utf8)
    [IO.File]::WriteAllText($status+'.tmp','1',$utf8)
  } finally {
    if($stage){try{RemoveStage $stage $dir}catch{}}
    if(Test-Path -LiteralPath ($status+'.tmp')){Move-Item -LiteralPath ($status+'.tmp') -Destination $status -Force}
  }
}
try {
  switch($q.action) {
    'worker-file' { $q=Get-Content -LiteralPath $q.requestFile -Raw -Encoding UTF8 | ConvertFrom-Json; Worker; Json $true; break }
    'start' {
      $status=JobPath $q.status
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($status)) | Out-Null
      if(Test-Path -LiteralPath ($status+'.request.json')){throw 'Transfer ID already used'}
      [IO.File]::WriteAllText($status+'.request.json',($q | ConvertTo-Json -Depth 12 -Compress),$utf8)
      $body=Json @{action='worker-file';requestFile=$status+'.request.json'}
      $script=Full $q.script
      $command="& ([scriptblock]::Create([IO.File]::ReadAllText('"+$script.Replace("'","''")+"'))) '"+$body.Replace("'","''")+"'"
      $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
      try {
        $worker=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-STA','-EncodedCommand',$encoded) -WindowStyle Hidden -PassThru
      } catch {
        Remove-Item -LiteralPath ($status+'.request.json') -ErrorAction SilentlyContinue
        throw
      }
      [IO.File]::WriteAllText($status+'.worker',[string]$worker.Id,$utf8)
      Json @{started=$true}; break
    }
    'status' {
      $status=JobPath $q.status
      if(!(Test-Path -LiteralPath $status)){
        if([IO.File]::Exists($status+'.worker')){
          $workerId=[int][IO.File]::ReadAllText($status+'.worker')
          if(!(Get-Process -Id $workerId -ErrorAction SilentlyContinue) -and ![IO.File]::Exists($status)){
            Json @{code='1';log='Transfer process exited without a result'};break
          }
        }
        $info=$null;$bytes=$null
        if([IO.File]::Exists($status+'.progress')){
          try{$info=[IO.File]::ReadAllText($status+'.progress') | ConvertFrom-Json;if($info.path){$bytes=TreeBytes $info.path}}catch{}
        }
        Json @{code=$null;bytes=$bytes;total=$info.total};break
      }
      $code=[IO.File]::ReadAllText($status).Trim()
      $log=if(Test-Path -LiteralPath ($status+'.log')){[IO.File]::ReadAllText($status+'.log')}else{''}
      $dest=if(Test-Path -LiteralPath ($status+'.dest')){[IO.File]::ReadAllText($status+'.dest') | ConvertFrom-Json}else{@()}
      Json @{code=$code;log=$log;dest=@($dest)};break
    }
    'cancel' {
      $status=JobPath $q.status
      if([IO.File]::Exists($status+'.request.json') -and ![IO.File]::Exists($status)){[IO.File]::WriteAllText($status+'.cancel','',$utf8)}
      Json $true;break
    }
    'status-clean' {
      $status=JobPath $q.status
      foreach($suffix in @('','.log','.dest','.request.json','.progress','.cancel','.worker','.tmp')){if(Test-Path -LiteralPath ($status+$suffix)){Remove-Item -LiteralPath ($status+$suffix) -Force}}
      Json $true;break
    }
    'drives' {
      $volumes=@([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in @('Fixed','Removable','Network') } | ForEach-Object { $_.Name -replace '\\','/' })
      Json $volumes;break
    }
    'browse' {
      $dir=Full $q.path
      if(![IO.Directory]::Exists($dir)){throw 'Folder not found'}
      Start-Process -FilePath explorer.exe -ArgumentList ('"'+$dir.TrimEnd('\')+'\."')
      Json $true;break
    }
    'list' {
      $items=@(Get-ChildItem -LiteralPath (Full $q.path) -Force | Where-Object {$_.Name -ne '.git' -and $_.Name -notmatch '^\.herdr-(upload|download|zip)\.'} | Select-Object -First 5001 | ForEach-Object {@{name=$_.Name;dir=$_.PSIsContainer;hidden=[bool]($_.Attributes -band [IO.FileAttributes]::Hidden);mtime=([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeMilliseconds();size=$_.Length}})
      Json @($items);break
    }
    'size' { Json (Get-Item -LiteralPath (Full $q.path)).Length;break }
    'stage-create' {
      $dir=Full $q.path
      if(![IO.Directory]::Exists($dir)){throw 'Upload folder does not exist'}
      $p=Join-Path $dir ('.herdr-upload.'+[Guid]::NewGuid().ToString('N'))
      [IO.Directory]::CreateDirectory($p) | Out-Null
      Json ($p -replace '\\','/');break
    }
    'stage-place' {
      $dir=Full $q.destination; $stage=Within $q.path $dir
      if([IO.Path]::GetFileName($stage) -notmatch '^\.herdr-upload\.[a-f0-9]{32}$'){throw 'Invalid remote staging path'}
      $names=@()
      foreach($item in Get-ChildItem -LiteralPath $stage -Force){$names+=[IO.Path]::GetFileName((Publish $item.FullName $dir $item.Name))}
      RemoveStage $stage $dir
      Json @($names);break
    }
    'stage-remove' { RemoveStage (Full $q.path) (Full $q.destination); Json $true;break }
    'clipboard-files' {
      Add-Type -AssemblyName System.Windows.Forms
      for($attempt=1;$attempt -le 3;$attempt++){
        try {
          $files=[string[]]@([Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { [string]$_ })
          break
        }catch{
          if($attempt -eq 3){throw}
          Start-Sleep -Milliseconds 75
        }
      }
      Json $files;break
    }
    'copy-path' { Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText([string]$q.path); Json $true;break }
    'reveal' { Start-Process explorer.exe -ArgumentList ('/select,"'+(Full $q.path)+'"') -WindowStyle Hidden; Json $true;break }
    'open' { Start-Process -FilePath (Full $q.path) -WindowStyle Hidden; Json $true;break }
    'downloads' {
      $key=Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
      $p=$key.'{374DE290-123F-4565-9164-39C4925E467B}'
      if(!$p){$p=Join-Path $env:USERPROFILE 'Downloads'}
      Json ([Environment]::ExpandEnvironmentVariables($p) -replace '\\','/');break
    }
    'new-file' { $p=Full $q.path;Name ([IO.Path]::GetFileName($p)) | Out-Null; [IO.File]::Open($p,[IO.FileMode]::CreateNew).Dispose(); Json $true;break }
    'new-folder' { $p=Full $q.path;Name ([IO.Path]::GetFileName($p)) | Out-Null; if(Test-Path -LiteralPath $p){throw 'Name already exists'}; New-Item -ItemType Directory -Path $p -ErrorAction Stop | Out-Null;Json $true;break }
    'rename' {
      $p=Full $q.path;$to=Full $q.to;Name ([IO.Path]::GetFileName($to)) | Out-Null
      if([IO.Directory]::Exists($p)){[IO.Directory]::Move($p,$to)}else{[IO.File]::Move($p,$to)}
      Json $true;break
    }
    'move-entry' {Json (MoveEntry $q.path $q.destination);break}
    'trash' {
      $p=Full $q.path; $root=Full $q.root
      if($p -eq $root -or $p -eq [IO.Path]::GetPathRoot($p) -or $p -eq $env:USERPROFILE){throw 'Refusing to remove root/home/current folder'}
      Add-Type -AssemblyName Microsoft.VisualBasic
      if([IO.Directory]::Exists($p)){[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin')}
      else{[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin')}
      Json $true;break
    }
    'remove' {
      $p=Full $q.path; $root=Full $q.root
      if($p -eq $root -or $p -eq [IO.Path]::GetPathRoot($p) -or $p -eq $env:USERPROFILE){throw 'Refusing to remove root/home/current folder'}
      NoLink $p
      Remove-Item -LiteralPath $p -Recurse -Force
      Json $true;break
    }
    'image' {
      $file=Full $q.path; $ext=[IO.Path]::GetExtension($file).ToLowerInvariant()
      if($ext -eq '.svg'){Json @{file=($file -replace '\\','/');w=$null;h=$null};break}
      Add-Type -AssemblyName System.Drawing
      $img=[Drawing.Image]::FromFile($file)
      try {
        $w=$img.Width;$h=$img.Height
        if($ext -in @('.tif','.tiff','.ico')){$out=$file+'.png';$img.Save($out,[Drawing.Imaging.ImageFormat]::Png);$file=$out}
      } finally {$img.Dispose()}
      Json @{file=($file -replace '\\','/');w=$w;h=$h};break
    }
    'preview-clean' {
      $p=Within $q.path (Join-Path $q.appHome 'data\files-transfer-windows\preview')
      if(Test-Path -LiteralPath $p){Remove-Item -LiteralPath $p -Recurse -Force}
      Json $true;break
    }
    'stage' {
      $dir=Within $q.destination (Join-Path $q.appHome 'data\files-transfer-windows\preview')
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dir)) | Out-Null
      if($q.remote){Scp @('-p','-B','-o','BatchMode=yes','-o','ConnectTimeout=15','--',[string]$q.source,($dir -replace '\\','/'))}
      else{[IO.File]::Copy((Full $q.source),$dir,$false)}
      $length=(Get-Item -LiteralPath $dir).Length
      if($length -gt 52428800){Remove-Item -LiteralPath $dir -Force;throw 'Image exceeds 50 MB preview limit'}
      Json @{file=($dir -replace '\\','/');bytes=$length};break
    }
    default {throw 'Unknown Windows operation'}
  }
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
