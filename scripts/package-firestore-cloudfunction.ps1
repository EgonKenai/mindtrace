param([string]$StoreDirectory)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ((Get-Location).Path -ne $root) { throw 'Run this script from the project root.' }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$id = [Guid]::NewGuid().ToString('N').Substring(0, 10)
$stage = Join-Path $root ".tmp/fs-function-$id"
$manifestPath = Join-Path $root ".tmp/fs-function-$id-manifest.json"
$extracted = Join-Path $root ".tmp/fs-function-$id-extracted"
$zipPath = Join-Path $root ".tmp/mindtrace-firestore-readonly-$id.zip"
if (-not $StoreDirectory) {
  $StoreDirectory = & node -e "const fs=require('node:fs'),y=require('./node_modules/.pnpm/node_modules/yaml'),p=require('node:path');const s=y.parse(fs.readFileSync('node_modules/.modules.yaml','utf8')).storeDir;console.log(p.basename(s)==='v11'?p.dirname(s):s);"
  if ($LASTEXITCODE -ne 0) { throw 'Cannot determine the existing offline package store.' }
}
$previousOptions = $env:NODE_OPTIONS
try {
  # Guard every packaging child against accidental registry or SDK network access.
  $guard = (Join-Path $PSScriptRoot 'offline-network-guard.cjs').Replace('\', '/')
  $env:NODE_OPTIONS = "--require=`"$guard`""
  & node scripts/build-firestore-cloudfunction.mjs --output $stage
  if ($LASTEXITCODE -ne 0) { throw 'Function compilation failed.' }
  # Trust only the exact closure extracted from the existing application lock.
  # This avoids pnpm 11 metadata policy requests even with --offline specified.
  & pnpm --dir $stage install --ignore-workspace --prod --offline --ignore-scripts --frozen-store --frozen-lockfile --trust-lockfile --store-dir $StoreDirectory --node-linker=hoisted --config.enable-global-virtual-store=false --package-import-method=copy
  if ($LASTEXITCODE -ne 0) { throw 'Offline dependency installation failed; no online fallback is allowed.' }
  & node scripts/verify-firestore-cloudfunction.cjs $stage $manifestPath
  if ($LASTEXITCODE -ne 0) { throw 'Dependency or safety verification failed.' }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $stream = [IO.File]::Open($zipPath, [IO.FileMode]::CreateNew)
  try {
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $false)
    try {
      foreach ($file in $manifest.files) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $stage $file.path), $file.path, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
      }
    } finally { $archive.Dispose() }
  } finally { $stream.Dispose() }
  $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    if ($archive.Entries.Count -ne $manifest.files.Count -or -not $archive.GetEntry('index.js')) { throw 'ZIP entry verification failed.' }
    foreach ($file in $manifest.files) {
      $entry = $archive.GetEntry($file.path)
      if (-not $entry -or $entry.Length -ne $file.size) { throw 'ZIP file size verification failed.' }
      $inputStream = $entry.Open()
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = [BitConverter]::ToString($sha.ComputeHash($inputStream)).Replace('-', '').ToLowerInvariant() }
      finally { $sha.Dispose(); $inputStream.Dispose() }
      if ($hash -ne $file.sha256) { throw 'ZIP content hash verification failed.' }
    }
  } finally { $archive.Dispose() }
  [IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extracted)
  & node scripts/verify-firestore-cloudfunction.cjs $extracted
  if ($LASTEXITCODE -ne 0) { throw 'Extracted ZIP runtime verification failed.' }
  [PSCustomObject]@{ zipPath = $zipPath; bytes = (Get-Item -LiteralPath $zipPath).Length; files = $manifest.files.Count; validated = $true } | ConvertTo-Json
} finally {
  $env:NODE_OPTIONS = $previousOptions
}
