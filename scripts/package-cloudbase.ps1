param([string]$PublicConfigPath)
$ErrorActionPreference = 'Stop'
$root = 'D:\Projects\AI-Mood-Journal'
$target = 'D:\Projects\mindtrace-cloudbase.zip'
if (Test-Path -LiteralPath $target) { throw 'Output ZIP already exists; choose a backup before rebuilding.' }
$roots = @('Dockerfile', '.dockerignore', '.npmrc', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'next.config.ts', 'tsconfig.json', 'next-env.d.ts', 'eslint.config.mjs')
$files = @($roots | ForEach-Object { Get-Item -LiteralPath (Join-Path $root $_) })
$files += @(Get-ChildItem -LiteralPath (Join-Path $root 'src'), (Join-Path $root 'public') -File -Recurse -Force)
$files += @(Get-Item -LiteralPath (Join-Path $root 'scripts/cloudbase-build.mjs'), (Join-Path $root 'scripts/qwen-smoke.ts'), (Join-Path $root 'scripts/gemini-smoke.ts'))
$configPath = if ($PublicConfigPath) { $PublicConfigPath } else { Join-Path $root 'cloudbase/firebase-public.example.json' }
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$keys = @('NEXT_PUBLIC_FIREBASE_API_KEY','NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN','NEXT_PUBLIC_FIREBASE_PROJECT_ID','NEXT_PUBLIC_FIREBASE_APP_ID')
if (@($config.PSObject.Properties).Count -ne 4 -or @($config.PSObject.Properties.Name | Where-Object { $_ -notin $keys }).Count) { throw 'Public config must contain only the four browser Firebase settings.' }
$patterns = @('-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----','AKIA[0-9A-Z]{16}','sk-[A-Za-z0-9_-]{20,}','gh[pousr]_[A-Za-z0-9]{30,}','"type"\s*:\s*"service_account"','(?i)(?:api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?token)\s*[=:]\s*["''][A-Za-z0-9_+/=-]{24,}["'']')
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($target, [IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($f in $files) {
    $name = $f.FullName.Substring($root.Length + 1).Replace('\','/')
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $name) | Out-Null
  }
  [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Resolve-Path -LiteralPath $configPath).Path, 'cloudbase/firebase-public.json') | Out-Null
} finally { $zip.Dispose() }
$zip = [IO.Compression.ZipFile]::OpenRead($target)
try {
  foreach ($entry in $zip.Entries) {
    if ($entry.FullName -match '(?i)(^|/)(node_modules|\.next|\.git|\.github|test-results|playwright-report|\.tmp|coverage|\.env[^/]*)(/|$)|\.(log|pem|key|p12|pfx|zip)$|service[-_]?account|credentials\.(?!ts\b)') { throw 'Forbidden file in archive.' }
    if ($entry.FullName -match '\.(png|jpg|jpeg|gif|ico|webp|woff2?)$') { continue }
    $reader = [IO.StreamReader]::new($entry.Open())
    try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
    foreach ($pattern in $patterns) { if ($text -match $pattern) { throw "Potential credential in $($entry.FullName)" } }
    if ($entry.FullName -ne 'cloudbase/firebase-public.json' -and $text -match 'AIza[0-9A-Za-z_-]{35}') { throw 'Unexpected API key outside public configuration.' }
    if ($entry.FullName -ne 'cloudbase/firebase-public.json') {
      $current = Join-Path $root $entry.FullName
      $stream = $entry.Open()
      try { $hash = [Security.Cryptography.SHA256]::Create(); $archiveHash = [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose(); $hash.Dispose() }
      $sourceHash = (Get-FileHash -LiteralPath $current -Algorithm SHA256).Hash
      if ($archiveHash -ne $sourceHash) { throw "Archive/source mismatch: $($entry.FullName)" }
    }
  }
  foreach ($required in @('Dockerfile', '.dockerignore', 'src/server/ai/qwen-provider.ts', 'scripts/qwen-smoke.ts')) {
    if (-not $zip.GetEntry($required)) { throw "Missing required archive entry: $required" }
  }
  [pscustomobject]@{ Archive=$target; Bytes=(Get-Item -LiteralPath $target).Length; Files=$zip.Entries.Count; PublicConfigComplete=(@($keys | Where-Object { -not $config.$_ }).Count -eq 0); SecretScan='Passed'; SourceHashes='Matched' } | ConvertTo-Json
} finally { $zip.Dispose() }
