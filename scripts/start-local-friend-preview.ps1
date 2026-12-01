<#
.SYNOPSIS
  Isolated local launcher for MindTrace China mainland friend-preview testing
  over cloudflared tunnel (PostgreSQL 16 on 127.0.0.1:55439 + Next.js on 127.0.0.1:3000).

.DESCRIPTION
  - Strictly isolated from existing PostgreSQL clusters on ports 55432 and 55433.
  - Uses dedicated data directory: D:\MindTraceLocal\postgres16-friend-preview
  - Initializes PostgreSQL 16 with self-signed local CA + TLS (SAN: 127.0.0.1, localhost),
    creates 6 least-privilege runtime login roles, applies migrations 0001-0009,
    runs offline China web runtime preflight, and starts Next.js on 127.0.0.1:3000.
  - Never prints passwords, 32-byte keys, Qwen API keys, or CloudBase secrets.

.PARAMETER Dev
  Start Next.js in development mode (`next dev`) instead of production standalone mode (`node .next/standalone/server.js`).

.PARAMETER Rebuild
  Force `next build` before starting Next.js in production mode.

.PARAMETER PreflightOnly
  Validate environment variables against `parseChinaWebRuntimeConfig` and exit without
  starting PostgreSQL or Next.js.

.PARAMETER KeepPostgresRunning
  Leave the local 55439 PostgreSQL instance running after Next.js exits.

.PARAMETER NextPort
  Localhost port for Next.js (default: 3000). Must match your `cloudflared tunnel --url`.
#>
[CmdletBinding()]
param(
  [switch]$Dev,
  [switch]$Rebuild,
  [switch]$PreflightOnly,
  [switch]$KeepPostgresRunning,
  [ValidateRange(1024, 65535)]
  [int]$NextPort = 3000
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# --- Hardcoded isolation constants (NEVER touch 55432 or 55433) ---
$RepoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$PreviewBaseDir = 'D:\MindTraceLocal\postgres16-friend-preview'
$PreviewDataDir = Join-Path $PreviewBaseDir 'data'
$PreviewTlsDir = Join-Path $PreviewBaseDir 'tls'
$PreviewSecretsDir = Join-Path $PreviewBaseDir 'secrets'
$PreviewLogFile = Join-Path $PreviewBaseDir 'postgres-friend-preview.log'
$PreviewVaultPath = Join-Path $PreviewSecretsDir 'preview-secrets.dpapi'
$PreviewCaCert = Join-Path $PreviewTlsDir 'ca.crt'
$PreviewCaKey = Join-Path $PreviewTlsDir 'ca.key'
$PreviewPgPort = 55439
$PreviewPgDatabase = 'mindtrace_cn_friend_preview'
$PgBinDir = 'D:\MindTraceLocal\postgres16-test\pgsql\bin'

if ($PreviewPgPort -in @(55432, 55433)) {
  throw 'SAFETY_ABORT: Refusing to touch protected ports 55432 or 55433.'
}

Add-Type -AssemblyName System.Security

function Set-PrivateAcl {
  param([Parameter(Mandatory)][string]$Path, [switch]$IsDirectory)
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $systemSid = New-Object Security.Principal.SecurityIdentifier([Security.Principal.WellKnownSidType]::LocalSystemSid, $null)
  $sections = [Security.AccessControl.AccessControlSections]::Access
  $acl = if ($IsDirectory) {
    [IO.Directory]::GetAccessControl($Path, $sections)
  } else {
    [IO.File]::GetAccessControl($Path, $sections)
  }
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) {
    [void]$acl.RemoveAccessRuleSpecific($rule)
  }
  if ($IsDirectory) {
    $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    $prop = [Security.AccessControl.PropagationFlags]::None
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', $inherit, $prop, 'Allow')))
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($systemSid, 'FullControl', $inherit, $prop, 'Allow')))
    [IO.Directory]::SetAccessControl($Path, $acl)
  } else {
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'Allow')))
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($systemSid, 'FullControl', 'Allow')))
    [IO.File]::SetAccessControl($Path, $acl)
  }
}

function New-RandomUrlSafeSecret {
  param([int]$ByteLength = 32)
  $bytes = New-Object byte[] $ByteLength
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function New-RandomHex32 {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Read-OrCreatePreviewVault {
  if (Test-Path -LiteralPath $PreviewVaultPath) {
    $protectedBytes = [IO.File]::ReadAllBytes($PreviewVaultPath)
    $plainBytes = [Security.Cryptography.ProtectedData]::Unprotect(
      $protectedBytes,
      $null,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    try {
      return ([Text.Encoding]::UTF8.GetString($plainBytes) | ConvertFrom-Json)
    } finally {
      [Array]::Clear($plainBytes, 0, $plainBytes.Length)
    }
  }

  New-Item -ItemType Directory -Path $PreviewBaseDir -Force | Out-Null
  Set-PrivateAcl -Path $PreviewBaseDir -IsDirectory
  New-Item -ItemType Directory -Path $PreviewSecretsDir -Force | Out-Null
  Set-PrivateAcl -Path $PreviewSecretsDir -IsDirectory

  $vault = [ordered]@{
    profile = 'friend-preview-55439'
    createdAtUtc = [DateTime]::UtcNow.ToString('o')
    passwords = [ordered]@{
      admin = New-RandomUrlSafeSecret 32
      app = New-RandomUrlSafeSecret 32
      identity = New-RandomUrlSafeSecret 32
      authGateway = New-RandomUrlSafeSecret 32
      authWorker = New-RandomUrlSafeSecret 32
      deletionGateway = New-RandomUrlSafeSecret 32
      deletionWorker = New-RandomUrlSafeSecret 32
    }
    chinaKeys = [ordered]@{
      version = 'fp-v1'
      session = New-RandomHex32
      challenge = New-RandomHex32
      hmac = New-RandomHex32
    }
  }

  $json = $vault | ConvertTo-Json -Compress -Depth 4
  $plainBytes = [Text.Encoding]::UTF8.GetBytes($json)
  try {
    $protectedBytes = [Security.Cryptography.ProtectedData]::Protect(
      $plainBytes,
      $null,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [IO.File]::WriteAllBytes($PreviewVaultPath, $protectedBytes)
    Set-PrivateAcl -Path $PreviewVaultPath
  } finally {
    [Array]::Clear($plainBytes, 0, $plainBytes.Length)
  }

  return ($json | ConvertFrom-Json)
}

function Find-OpenSslExe {
  $cmd = Get-Command openssl -ErrorAction SilentlyContinue
  if ($cmd -and (Test-Path -LiteralPath $cmd.Source)) {
    return $cmd.Source
  }
  $candidates = New-Object System.Collections.Generic.List[string]
  $git = Get-Command git -ErrorAction SilentlyContinue
  if ($git) {
    $gitRoot = Split-Path (Split-Path $git.Source -Parent) -Parent
    $candidates.Add((Join-Path $gitRoot 'usr\bin\openssl.exe'))
    $candidates.Add((Join-Path $gitRoot 'mingw64\bin\openssl.exe'))
  }
  $candidates.Add('C:\Program Files\Git\usr\bin\openssl.exe')
  $candidates.Add('C:\Program Files\Git\mingw64\bin\openssl.exe')
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }
  throw 'OPENSSL_NOT_FOUND: Install Git for Windows or add openssl.exe to PATH to generate local PostgreSQL TLS certificates.'
}

function Invoke-OpenSsl {
  param(
    [Parameter(Mandatory)][string]$OpenSslExe,
    [Parameter(Mandatory)][string]$Arguments,
    [Parameter(Mandatory)][string]$FailureCode
  )
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $OpenSslExe
  $psi.Arguments = $Arguments
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $proc = [Diagnostics.Process]::new()
  $proc.StartInfo = $psi
  try {
    [void]$proc.Start()
    $null = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    if ($proc.ExitCode -ne 0) {
      throw "${FailureCode}: $($stderr.Trim())"
    }
  } finally {
    $proc.Dispose()
  }
}

function Ensure-LocalPostgresTlsCerts {
  param([Parameter(Mandatory)][string]$ServerCertPath, [Parameter(Mandatory)][string]$ServerKeyPath)

  if ((Test-Path -LiteralPath $PreviewCaCert) -and (Test-Path -LiteralPath $ServerCertPath) -and (Test-Path -LiteralPath $ServerKeyPath)) {
    return
  }

  $openssl = Find-OpenSslExe
  New-Item -ItemType Directory -Path $PreviewTlsDir -Force | Out-Null
  Set-PrivateAcl -Path $PreviewTlsDir -IsDirectory

  $caConf = Join-Path $PreviewTlsDir 'ca.cnf'
  $srvConf = Join-Path $PreviewTlsDir 'server.cnf'
  $srvExt = Join-Path $PreviewTlsDir 'server.ext'
  $srvCsr = Join-Path $PreviewTlsDir 'server.csr'

  try {
    $caConfContent = @"
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no

[dn]
CN = MindTrace Friend Preview Local CA

[v3_ca]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
"@
    [IO.File]::WriteAllText($caConf, $caConfContent, [Text.UTF8Encoding]::new($false))

    $srvConfContent = @"
[req]
distinguished_name = dn
prompt = no

[dn]
CN = 127.0.0.1
"@
    [IO.File]::WriteAllText($srvConf, $srvConfContent, [Text.UTF8Encoding]::new($false))

    $srvExtContent = @"
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:127.0.0.1,DNS:localhost
"@
    [IO.File]::WriteAllText($srvExt, $srvExtContent, [Text.UTF8Encoding]::new($false))

    if (-not (Test-Path -LiteralPath $PreviewCaCert) -or -not (Test-Path -LiteralPath $PreviewCaKey)) {
      Invoke-OpenSsl -OpenSslExe $openssl `
        -Arguments "req -x509 -newkey rsa:2048 -nodes -days 365 -config `"$caConf`" -extensions v3_ca -keyout `"$PreviewCaKey`" -out `"$PreviewCaCert`"" `
        -FailureCode 'OPENSSL_CA_GENERATION_FAILED'
      Set-PrivateAcl -Path $PreviewCaKey
      Set-PrivateAcl -Path $PreviewCaCert
    }

    Invoke-OpenSsl -OpenSslExe $openssl `
      -Arguments "req -newkey rsa:2048 -nodes -config `"$srvConf`" -keyout `"$ServerKeyPath`" -out `"$srvCsr`"" `
      -FailureCode 'OPENSSL_SERVER_CSR_FAILED'

    Invoke-OpenSsl -OpenSslExe $openssl `
      -Arguments "x509 -req -in `"$srvCsr`" -CA `"$PreviewCaCert`" -CAkey `"$PreviewCaKey`" -CAcreateserial -out `"$ServerCertPath`" -days 365 -extfile `"$srvExt`"" `
      -FailureCode 'OPENSSL_SERVER_CERT_SIGN_FAILED'

    Set-PrivateAcl -Path $ServerKeyPath
    Set-PrivateAcl -Path $ServerCertPath
  } finally {
    foreach ($tmp in @($caConf, $srvConf, $srvExt, $srvCsr)) {
      if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
  }
}

function Test-TcpPortListening {
  param([int]$Port)
  $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
  return @($listeners | Where-Object { $_.Port -eq $Port }).Count -gt 0
}

function Invoke-ChinaPreflight {
  param([Parameter(Mandatory)][string]$NodeExe)

  $preflightCode = @'
import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = process.cwd();
function resolveTsCandidate(base) {
  return [base, `${base}.ts`, path.join(base, "index.ts")].find((p) => existsSync(p) && statSync(p).isFile());
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const resolved = resolveTsCandidate(path.join(rootDir, "src", specifier.slice(2)));
      if (resolved) {
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const resolved = resolveTsCandidate(path.resolve(parentDir, specifier));
      if (resolved) {
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { runChinaWebRuntimePreflightCli } = await import("./src/server/china-runtime/preflight.ts");
process.exitCode = runChinaWebRuntimePreflightCli({
  argv: ["--require-opt-in"],
  env: process.env,
});
'@

  Push-Location $RepoRoot
  try {
    $preflightCode | & $NodeExe --no-warnings --conditions=react-server --experimental-transform-types --input-type=module - | Out-Host
    return $LASTEXITCODE
  } finally {
    Pop-Location
  }
}

function Invoke-BootstrapNode {
  param(
    [Parameter(Mandatory)][string]$NodeExe,
    [Parameter(Mandatory)][string]$Mode,
    [Parameter(Mandatory)]$Vault
  )

  $bootstrapScript = Join-Path $PSScriptRoot 'friend-preview-pg-bootstrap.cjs'
  $packet = [ordered]@{
    mode = $Mode
    caPath = $PreviewCaCert
    passwords = [ordered]@{
      admin = $Vault.passwords.admin
      app = $Vault.passwords.app
      identity = $Vault.passwords.identity
      authGateway = $Vault.passwords.authGateway
      authWorker = $Vault.passwords.authWorker
      deletionGateway = $Vault.passwords.deletionGateway
      deletionWorker = $Vault.passwords.deletionWorker
    }
  } | ConvertTo-Json -Compress -Depth 4

  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $NodeExe
  $psi.Arguments = "`"$bootstrapScript`""
  $psi.WorkingDirectory = $RepoRoot
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = [Diagnostics.Process]::new()
  $proc.StartInfo = $psi
  try {
    [void]$proc.Start()
    $proc.StandardInput.Write($packet)
    $proc.StandardInput.Close()
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    foreach ($line in ($stdout -split "`r?`n")) {
      if ($line.Trim()) { Write-Host "[PG Bootstrap] $line" }
    }
    if ($proc.ExitCode -ne 0) {
      if ($stderr.Trim()) { Write-Host "[PG Bootstrap stderr] $stderr" -ForegroundColor Yellow }
      throw "PG_BOOTSTRAP_FAILED (exit $($proc.ExitCode))"
    }
  } finally {
    $packet = $null
    $proc.Dispose()
  }
}

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$startedPostgresHere = $false
$pgCtlExe = Join-Path $PgBinDir 'pg_ctl.exe'
$initDbExe = Join-Path $PgBinDir 'initdb.exe'

try {
  Write-Host '=== MindTrace China Friend-Preview Launcher (Isolated Port 55439) ===' -ForegroundColor Cyan

  # 1. Read or create isolated DPAPI vault (never touches 55432/55433)
  if ($PreflightOnly -and -not (Test-Path -LiteralPath $PreviewVaultPath)) {
    $vault = [pscustomobject]@{
      passwords = [pscustomobject]@{
        admin = New-RandomUrlSafeSecret 32
        app = New-RandomUrlSafeSecret 32
        identity = New-RandomUrlSafeSecret 32
        authGateway = New-RandomUrlSafeSecret 32
        authWorker = New-RandomUrlSafeSecret 32
        deletionGateway = New-RandomUrlSafeSecret 32
        deletionWorker = New-RandomUrlSafeSecret 32
      }
      chinaKeys = [pscustomobject]@{
        version = 'fp-v1'
        session = New-RandomHex32
        challenge = New-RandomHex32
        hmac = New-RandomHex32
      }
    }
  } else {
    $vault = Read-OrCreatePreviewVault
  }

  # 2. Prepare China Web Runtime environment variables
  $env:NODE_ENV = if ($Dev) { 'development' } else { 'production' }
  $env:AUTH_PROVIDER = 'cloudbase'
  $env:DATA_BACKEND = 'postgres'
  $env:APP_MARKET = 'cn'
  $env:MINDTRACE_CN_PRODUCTION_RUNTIME = '1'
  $env:POSTHOG_ENABLED = 'false'
  $env:POSTHOG_PROJECT_KEY = ''
  Remove-Item Env:MINDTRACE_CN_LOCAL_TEST -ErrorAction SilentlyContinue

  $env:MINDTRACE_PG_HOST = '127.0.0.1'
  $env:MINDTRACE_PG_PORT = [string]$PreviewPgPort
  $env:MINDTRACE_PG_DATABASE = $PreviewPgDatabase
  $env:MINDTRACE_PG_TLS = 'true'
  $env:NODE_EXTRA_CA_CERTS = $PreviewCaCert

  $env:MINDTRACE_PG_APP_USER = 'mindtrace_fp_app'
  $env:MINDTRACE_PG_APP_PASSWORD = $vault.passwords.app
  $env:MINDTRACE_PG_IDENTITY_USER = 'mindtrace_fp_identity'
  $env:MINDTRACE_PG_IDENTITY_PASSWORD = $vault.passwords.identity
  $env:MINDTRACE_PG_AUTH_GATEWAY_USER = 'mindtrace_fp_auth_gateway'
  $env:MINDTRACE_PG_AUTH_GATEWAY_PASSWORD = $vault.passwords.authGateway
  $env:MINDTRACE_PG_AUTH_WORKER_USER = 'mindtrace_fp_auth_worker'
  $env:MINDTRACE_PG_AUTH_WORKER_PASSWORD = $vault.passwords.authWorker
  $env:MINDTRACE_PG_DELETION_GATEWAY_USER = 'mindtrace_fp_deletion_gateway'
  $env:MINDTRACE_PG_DELETION_GATEWAY_PASSWORD = $vault.passwords.deletionGateway

  $env:MINDTRACE_CHINA_KEY_VERSION = $vault.chinaKeys.version
  $env:MINDTRACE_CHINA_SESSION_KEY = $vault.chinaKeys.session
  $env:MINDTRACE_CHINA_CHALLENGE_KEY = $vault.chinaKeys.challenge
  $env:MINDTRACE_CHINA_HMAC_KEY = $vault.chinaKeys.hmac

  # Default trusted proxy policy for cloudflared tunnel unless caller overrode it
  if ([string]::IsNullOrWhiteSpace($env:MINDTRACE_TRUSTED_PROXY_MODE)) {
    $env:MINDTRACE_TRUSTED_PROXY_MODE = 'single-header'
    $env:MINDTRACE_TRUSTED_PROXY_HEADER = 'cf-connecting-ip'
  }

  # 3. Run pure offline runtime preflight BEFORE touching PostgreSQL or Next.js
  Write-Host '[1/5] Running offline China web runtime preflight...' -ForegroundColor Cyan
  $preflightExit = Invoke-ChinaPreflight -NodeExe $nodeExe
  if ($preflightExit -ne 0) {
    throw 'CHINA_WEB_PREFLIGHT_FAILED: Fix the missing/invalid terminal environment variables reported above (APP_ORIGIN, CLOUDBASE_AUTH_*, QWEN_*, etc.) and retry.'
  }

  if ($PreflightOnly) {
    Write-Host 'Preflight passed (-PreflightOnly specified). Exiting without starting DB or Next.js.' -ForegroundColor Green
    exit 0
  }

  # 4. Verify PostgreSQL 16 binaries (read-only binary location)
  foreach ($exe in @('postgres.exe', 'pg_ctl.exe', 'initdb.exe')) {
    $full = Join-Path $PgBinDir $exe
    if (-not (Test-Path -LiteralPath $full)) {
      throw "PG_BINARY_MISSING: Expected $full"
    }
  }

  # 5. Initialize isolated cluster on D:\MindTraceLocal\postgres16-friend-preview if needed
  $isFreshCluster = -not (Test-Path -LiteralPath (Join-Path $PreviewDataDir 'PG_VERSION'))
  if ($isFreshCluster) {
    Write-Host "[2/5] Initializing new isolated PostgreSQL 16 cluster at $PreviewDataDir (port $PreviewPgPort)..." -ForegroundColor Cyan
    if (Test-TcpPortListening -Port $PreviewPgPort) {
      throw "PORT_55439_OCCUPIED: Port $PreviewPgPort is already in use before initdb."
    }

    $pwFile = Join-Path $PreviewSecretsDir ("initdb-" + [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
      [IO.File]::WriteAllText($pwFile, $vault.passwords.admin, [Text.UTF8Encoding]::new($false))
      Set-PrivateAcl -Path $pwFile
      & $initDbExe -D $PreviewDataDir -U postgres --encoding=UTF8 --locale=C --auth=scram-sha-256 --pwfile=$pwFile
      if ($LASTEXITCODE -ne 0) { throw 'PG_INITDB_FAILED' }
    } finally {
      if (Test-Path -LiteralPath $pwFile) {
        [IO.File]::WriteAllText($pwFile, ('0' * 64), [Text.UTF8Encoding]::new($false))
        Remove-Item -LiteralPath $pwFile -Force -ErrorAction SilentlyContinue
      }
    }

    Set-PrivateAcl -Path $PreviewDataDir -IsDirectory
  } else {
    Write-Host "[2/5] Reusing existing isolated PostgreSQL 16 cluster at $PreviewDataDir (port $PreviewPgPort)..." -ForegroundColor Cyan
  }

  # Ensure TLS certs and isolated PG configuration exist (recovers cleanly if a prior run failed after initdb)
  Ensure-LocalPostgresTlsCerts `
    -ServerCertPath (Join-Path $PreviewDataDir 'server.crt') `
    -ServerKeyPath (Join-Path $PreviewDataDir 'server.key')

  $hbaPath = Join-Path $PreviewDataDir 'pg_hba.conf'
  $hbaMarker = '# MindTrace friend-preview isolated cluster (TLS + SCRAM-SHA-256 on loopback only)'
  $currentHba = if (Test-Path -LiteralPath $hbaPath) { [IO.File]::ReadAllText($hbaPath) } else { '' }
  if (-not $currentHba.Contains($hbaMarker)) {
    $hba = @"
$hbaMarker
hostssl all all 127.0.0.1/32 scram-sha-256
host    all all 0.0.0.0/0    reject
host    all all ::0/0        reject
"@
    [IO.File]::WriteAllText($hbaPath, $hba, [Text.UTF8Encoding]::new($false))
  }

  $pgConfPath = Join-Path $PreviewDataDir 'postgresql.conf'
  $pgConfMarker = '# MindTrace friend-preview isolated cluster settings'
  $currentPgConf = if (Test-Path -LiteralPath $pgConfPath) { [IO.File]::ReadAllText($pgConfPath) } else { '' }
  if (-not $currentPgConf.Contains($pgConfMarker)) {
    $pgConfExtra = @"

$pgConfMarker
listen_addresses = '127.0.0.1'
port = $PreviewPgPort
ssl = on
ssl_cert_file = 'server.crt'
ssl_key_file = 'server.key'
log_statement = 'none'
log_min_error_statement = 'panic'
log_parameter_max_length = 0
log_parameter_max_length_on_error = 0
"@
    [IO.File]::AppendAllText($pgConfPath, $pgConfExtra, [Text.UTF8Encoding]::new($false))
  }

  # 6. Start PostgreSQL 16 on 127.0.0.1:55439 if not already running
  $pidFile = Join-Path $PreviewDataDir 'postmaster.pid'
  if (-not (Test-Path -LiteralPath $pidFile)) {
    if (Test-TcpPortListening -Port $PreviewPgPort) {
      throw "PORT_55439_OCCUPIED: Port $PreviewPgPort is already listening without our postmaster.pid."
    }
    Write-Host "[3/5] Starting PostgreSQL 16 on 127.0.0.1:$PreviewPgPort (TLS enabled)..." -ForegroundColor Cyan
    & $pgCtlExe -D $PreviewDataDir -l $PreviewLogFile -w -t 30 start
    if ($LASTEXITCODE -ne 0) { throw 'PG_CTL_START_FAILED' }
    $startedPostgresHere = $true
  } else {
    Write-Host "[3/5] PostgreSQL 16 on 127.0.0.1:$PreviewPgPort is already running." -ForegroundColor Cyan
  }

  # 7. Bootstrap / verify database, 6 roles, and 0001-0009 migrations over TLS
  Write-Host '[4/5] Applying/verifying 0001-0009 migrations and 6 runtime roles over TLS...' -ForegroundColor Cyan
  Invoke-BootstrapNode -NodeExe $nodeExe -Mode 'bootstrap' -Vault $vault

  # 8. Start Next.js on 127.0.0.1:$NextPort
  if (Test-TcpPortListening -Port $NextPort) {
    throw "NEXT_PORT_OCCUPIED: 127.0.0.1:$NextPort is already in use."
  }

  $pnpmCmd = (Get-Command pnpm -ErrorAction Stop).Source
  Push-Location $RepoRoot
  try {
    if ($Dev) {
      Write-Host "[5/5] Starting Next.js (dev) on http://127.0.0.1:$NextPort ..." -ForegroundColor Green
      Write-Host "      Public origin (APP_ORIGIN): $env:APP_ORIGIN" -ForegroundColor Green
      Write-Host "      Next step: ensure cloudflared is forwarding to http://127.0.0.1:$NextPort" -ForegroundColor Green
      & $pnpmCmd exec next dev -H 127.0.0.1 -p $NextPort
    } else {
      $buildId = Join-Path $RepoRoot '.next\BUILD_ID'
      $standaloneDir = Join-Path $RepoRoot '.next\standalone'
      $standaloneServer = Join-Path $standaloneDir 'server.js'
      if ($Rebuild -or -not (Test-Path -LiteralPath $buildId) -or -not (Test-Path -LiteralPath $standaloneServer)) {
        Write-Host '[5/5] Building Next.js production bundle (next build)...' -ForegroundColor Cyan
        & $pnpmCmd exec next build
        if ($LASTEXITCODE -ne 0) { throw 'NEXT_BUILD_FAILED' }
      }
      if (-not (Test-Path -LiteralPath $standaloneServer)) {
        throw "NEXT_STANDALONE_MISSING: Expected $standaloneServer after next build."
      }

      $sourceStaticDir = Join-Path $RepoRoot '.next\static'
      $targetNextDir = Join-Path $standaloneDir '.next'
      $targetStaticDir = Join-Path $targetNextDir 'static'
      if (Test-Path -LiteralPath $sourceStaticDir) {
        New-Item -ItemType Directory -Path $targetNextDir -Force | Out-Null
        if (Test-Path -LiteralPath $targetStaticDir) {
          Remove-Item -LiteralPath $targetStaticDir -Recurse -Force
        }
        Copy-Item -LiteralPath $sourceStaticDir -Destination $targetStaticDir -Recurse -Force
      }

      $sourcePublicDir = Join-Path $RepoRoot 'public'
      $targetPublicDir = Join-Path $standaloneDir 'public'
      if (Test-Path -LiteralPath $sourcePublicDir) {
        if (Test-Path -LiteralPath $targetPublicDir) {
          Remove-Item -LiteralPath $targetPublicDir -Recurse -Force
        }
        Copy-Item -LiteralPath $sourcePublicDir -Destination $targetPublicDir -Recurse -Force
      }

      $env:HOSTNAME = '127.0.0.1'
      $env:PORT = [string]$NextPort
      Write-Host "[5/5] Starting Next.js (standalone production) on http://127.0.0.1:$NextPort ..." -ForegroundColor Green
      Write-Host "      Public origin (APP_ORIGIN): $env:APP_ORIGIN" -ForegroundColor Green
      Write-Host "      Next step: ensure cloudflared is forwarding to http://127.0.0.1:$NextPort" -ForegroundColor Green
      & $nodeExe $standaloneServer
    }
  } finally {
    Pop-Location
  }
} finally {
  if ($startedPostgresHere -and -not $KeepPostgresRunning) {
    Write-Host "`nStopping isolated PostgreSQL 16 (port $PreviewPgPort)..." -ForegroundColor Cyan
    if (Test-Path -LiteralPath (Join-Path $PreviewDataDir 'postmaster.pid')) {
      & $pgCtlExe -D $PreviewDataDir -m fast -w -t 20 stop | Out-Null
    }
  }

  # Wipe secret env vars from current PowerShell session on exit
  foreach ($key in @(
    'MINDTRACE_PG_APP_PASSWORD',
    'MINDTRACE_PG_IDENTITY_PASSWORD',
    'MINDTRACE_PG_AUTH_GATEWAY_PASSWORD',
    'MINDTRACE_PG_AUTH_WORKER_PASSWORD',
    'MINDTRACE_PG_DELETION_GATEWAY_PASSWORD',
    'MINDTRACE_CHINA_SESSION_KEY',
    'MINDTRACE_CHINA_CHALLENGE_KEY',
    'MINDTRACE_CHINA_HMAC_KEY'
  )) {
    Remove-Item "Env:$key" -ErrorAction SilentlyContinue
  }
}
