# Shared filesystem-only helpers. Dot-sourcing never reads state or credentials.
function Get-V2SafeFileTarget([string]$Path) {
 if([string]::IsNullOrWhiteSpace($Path)){throw 'V2_ATOMIC_PATH_REJECTED'}
 $normalized=$Path.Replace('/','\')
 if($normalized -cnotmatch '^[A-Za-z]:\\' -or $normalized.Substring(2).Contains(':')){throw 'V2_ATOMIC_PATH_REJECTED'}
 $parts=$normalized.Substring(3).Split('\')
 foreach($part in $parts){if([string]::IsNullOrWhiteSpace($part) -or $part -in @('.','..') -or $part.EndsWith('.') -or $part.EndsWith(' ') -or $part.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0){throw 'V2_ATOMIC_PATH_REJECTED'}}
 $full=[IO.Path]::GetFullPath($normalized)
 if(-not [string]::Equals($full,$normalized,[StringComparison]::OrdinalIgnoreCase)){throw 'V2_ATOMIC_PATH_REJECTED'}
 $directory=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($full))
 while($null -ne $directory){
  if(-not $directory.Exists){throw 'V2_ATOMIC_PARENT_REQUIRED'}
  if($directory.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'V2_EVIDENCE_LINK_REJECTED'}
  $directory=$directory.Parent
 }
 if([IO.Directory]::Exists($full)){throw 'V2_ATOMIC_FILE_REQUIRED'}
 $item=Get-Item -LiteralPath $full -Force -ErrorAction SilentlyContinue
 if($null -ne $item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'V2_EVIDENCE_LINK_REJECTED'}
 return $full
}
function Complete-V2AtomicFile([string]$Pending,[string]$Destination,[bool]$ReplaceExisting) {
 $source=Get-V2SafeFileTarget $Pending;$target=Get-V2SafeFileTarget $Destination
 if(-not [string]::Equals([IO.Path]::GetDirectoryName($source),[IO.Path]::GetDirectoryName($target),[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($source) -cnotmatch '^(?:credentials\.dpapi\.)?[a-f0-9]{32}\.pending$' -or -not [IO.File]::Exists($source)){throw 'V2_ATOMIC_SOURCE_REJECTED'}
 # PS 5.1 converts an ordinary $null string argument to ""; typed null is required.
 if($ReplaceExisting){[IO.File]::Replace($source,$target,[NullString]::Value)}else{[IO.File]::Move($source,$target)}
}
